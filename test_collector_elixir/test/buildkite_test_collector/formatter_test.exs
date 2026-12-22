defmodule BuildkiteTestCollector.FormatterTest do
  @moduledoc false

  use BuildkiteTestCollector.EnvironmentCase
  use Mimic

  import BuildkiteTestCollector.ExUnitDataHelpers
  import ExUnit.CaptureIO
  alias BuildkiteTestCollector.{CiEnv, Duration, Formatter, HttpTransport, Instant, Payload}

  setup do
    state = %{
      payload: CiEnv.Generic |> Payload.init() |> Payload.set_start_time(Instant.now()),
      stream: false,
      timings: %{},
      spans: %{}
    }

    {:ok, state: state}
  end

  describe "init/0" do
    test "when no CI environment is detected, it doesn't start" do
      CiEnv
      |> stub(:detect_env, fn -> :error end)

      assert :ignore = Formatter.init(register: false)
    end

    test "when a CI environment is detected, it starts normally" do
      CiEnv
      |> stub(:detect_env, fn -> {:ok, CiEnv.Generic} end)

      assert {:ok, _pid} = Formatter.init(register: false)
    end
  end

  describe ":test_started event" do
    test "it places the start time in the formatter state",
         %{state: state} do
      test = passing_test()

      {:noreply, state} = Formatter.handle_cast({:test_started, test}, state)

      since =
        state.timings
        |> Map.get(test_id(test))
        |> Duration.elapsed()

      assert_in_delta since.usec, 0, 100
    end
  end

  describe ":test_finished event" do
    test "logs rejected batches and waits for another full batch", %{state: state} do
      previous = Application.fetch_env(:buildkite_test_collector, :batch_size)

      on_exit(fn ->
        case previous do
          {:ok, size} -> Application.put_env(:buildkite_test_collector, :batch_size, size)
          :error -> Application.delete_env(:buildkite_test_collector, :batch_size)
        end
      end)

      Application.put_env(:buildkite_test_collector, :batch_size, 2)
      expect(Req, :post, 2, fn _ -> {:ok, %Req.Response{status: 503}} end)

      log =
        ExUnit.CaptureLog.capture_log(fn ->
          state = Enum.reduce(1..5, state, fn _, state -> finish(passing_test(), state) end)
          assert state.payload.data_size == 1
        end)

      assert log =~ "503"
    end

    test "it removes the start time from the formatter state",
         %{state: state} do
      test = passing_test()
      state = %{state | timings: Map.put(state.timings, test_id(test), Instant.now())}

      {:noreply, state} = Formatter.handle_cast({:test_finished, test}, state)

      refute Map.has_key?(state.timings, test_id(test))
    end

    test "places a new test result in the payload", %{state: state} do
      test = passing_test()
      state = %{state | timings: Map.put(state.timings, test_id(test), Instant.now())}

      {:noreply, state} = Formatter.handle_cast({:test_finished, test}, state)

      assert Enum.count(state.payload.data) == 1
    end

    test "it moves any spans into the test history", %{state: state} do
      test = passing_test()

      span = %{
        section: :annotation,
        duration: Duration.from_microseconds(100)
      }

      state =
        state
        |> Map.merge(%{
          timings: Map.put(state.timings, test_id(test), Instant.now()),
          spans: Map.put(state.spans, test_id(test), [span])
        })

      {:noreply, state} = Formatter.handle_cast({:test_finished, test}, state)
      [test_result] = state.payload.data

      assert [^span] = test_result.history.children
    end
  end

  describe "program status" do
    setup :clear_environment
    setup :stub_generic_ci_environment

    setup do
      parent = System.get_env("BKTEST_PROGRAM_STATUS_PARENT_ID")
      System.delete_env("BKTEST_PROGRAM_STATUS_PARENT_ID")

      on_exit(fn ->
        System.delete_env("BUILDKITE_PROGRAM_STATUS")
        System.delete_env("BKTEST_PROGRAM_STATUS_PARENT_ID")
        if parent, do: System.put_env("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)
      end)

      :ok
    end

    test "each failed attempt gets its own named line, even if the retry passes", %{state: state} do
      System.put_env("BUILDKITE_PROGRAM_STATUS", "true")
      failed = failing_test()
      passed = %{failed | state: nil}

      output =
        capture_io(:stderr, fn ->
          Enum.reduce(
            [failed, failed, passed, skipped_test(), invalid_test(), excluded_test()],
            state,
            &finish/2
          )
        end)

      lines = String.split(output, "\n", trim: true)
      assert [first, second] = lines
      assert first != second

      for line <- lines do
        assert [_, title, msg] =
                 Regex.run(
                   ~r/^\e\]7501;state=error:id=[a-f0-9]{32}:app=exunit:title=([^:]+):msg=(.+)\e\\Failed: FailingTest test failing$/,
                   line
                 )

        assert Base.decode64!(title) == "FailingTest test failing"
        assert Base.decode64!(msg) == "Assertion failed"
      end
    end

    test "nests failed attempts under the specific bktest invocation", %{state: state} do
      System.put_env("BUILDKITE_PROGRAM_STATUS", "true")

      for command <- ~w(run pool/run pool/exec pool/consume),
          invocation <- ~w(0123456789abcdef0123456789abcdef fedcba9876543210fedcba9876543210) do
        parent = "bktest/#{command}/#{invocation}"
        System.put_env("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)

        output =
          capture_io(:stderr, fn ->
            finish(failing_test(), state)
            finish(failing_test(), state)
          end)

        assert [[first], [second]] =
                 Regex.scan(~r/:id=([^:]+):app=/, output, capture: :all_but_first)

        assert first != second

        for id <- [first, second] do
          assert id =~ ~r"\A#{parent}/[a-f0-9]{32}\z"
        end
      end
    end

    test "keeps markers standalone for missing or malformed invocation IDs", %{state: state} do
      System.put_env("BUILDKITE_PROGRAM_STATUS", "true")
      invocation = "0123456789abcdef0123456789abcdef"

      for parent <- [
            "bktest/run",
            "bktest/pool/run",
            "bktest/pool/exec",
            "bktest/pool/consume",
            "bktest/plan/#{invocation}",
            "bktest/run/#{String.upcase(invocation)}",
            "bktest/run/#{String.slice(invocation, 0, 31)}",
            "bktest/run/#{invocation}0",
            "bktest/run/#{invocation}\n",
            "bktest/run/#{invocation}/extra",
            "other/bktest/run/#{invocation}",
            ""
          ] do
        System.put_env("BKTEST_PROGRAM_STATUS_PARENT_ID", parent)
        output = capture_io(:stderr, fn -> finish(failing_test(), state) end)
        assert output =~ ~r/:id=[a-f0-9]{32}:app=exunit:/
      end
    end

    test "a missing start and retrying an upload add no markers", %{state: state} do
      System.put_env("BUILDKITE_PROGRAM_STATUS", "1")
      expect(HttpTransport, :maybe_send_batch, fn payload -> {:error, :timeout, payload} end)

      expect(HttpTransport, :send, fn payload ->
        assert [%{result: "failed"}] = payload.data
        {:ok, %{}}
      end)

      output =
        capture_io(:stderr, fn ->
          state = finish(failing_test(), state)
          {:noreply, state} = Formatter.handle_cast({:test_finished, failing_test()}, state)
          Formatter.handle_cast({:suite_finished, %{}}, state)
        end)

      assert length(Regex.scan(~r/\e\]7501;/, output)) == 1
    end

    test "keeps the visible name and title on one line within the UTF-8 byte limit", %{
      state: state
    } do
      System.put_env("BUILDKITE_PROGRAM_STATUS", "1")
      name = String.to_atom("test\n\e\a" <> String.duplicate("🍎", 60))
      output = capture_io(:stderr, fn -> finish(%{failing_test() | name: name}, state) end)
      [_, title] = Regex.run(~r/:title=([^:]+):/, output)
      assert Base.decode64!(title) == "FailingTest test " <> String.duplicate("🍎", 43)
      assert String.ends_with?(output, "Failed: #{Base.decode64!(title)}\n")
    end

    test "stays silent in CI without a true override", %{state: state} do
      for value <- [nil, "0", "false", "invalid"] do
        if value, do: System.put_env("BUILDKITE_PROGRAM_STATUS", value)
        assert capture_io(:stderr, fn -> finish(failing_test(), state) end) == ""
      end
    end
  end

  describe ":suite_started event" do
    test "it sets the payload started_at time", %{state: state} do
      {:noreply, state} = Formatter.handle_cast({:suite_started, []}, state)

      since = state.payload.started_at |> Duration.elapsed()

      assert_in_delta since.usec, 0, 100
    end
  end

  describe ":suite_finished event" do
    test "it sends the payload to the API", %{state: state} do
      HttpTransport
      |> expect(:send, fn payload ->
        assert payload == state.payload
      end)

      Formatter.handle_cast({:suite_finished, %{}}, state)
    end
  end

  describe ":add_span event" do
    test "when the span has a valid section and duration, it stores the span in the state", %{
      state: state
    } do
      test_id = test_id(passing_test())

      span = %{
        section: :annotation,
        duration: Duration.from_microseconds(100)
      }

      assert {:noreply, state} = Formatter.handle_cast({:add_span, test_id, span}, state)
      assert [^span] = Map.get(state.spans, test_id)
    end

    test "when the span has a valid section and start and end times, it adds the duration and stores the span in the state",
         %{state: state} do
      test_id = test_id(passing_test())

      start_at = Instant.now()
      end_at = Instant.add(start_at, Duration.from_seconds(13))

      span = %{section: :sql, start_at: start_at, end_at: end_at}

      assert {:noreply, state} = Formatter.handle_cast({:add_span, test_id, span}, state)
      assert [span] = Map.get(state.spans, test_id)
      assert span.duration.usec == 13_000_000
    end
  end

  defp finish(test, state) do
    {:noreply, state} = Formatter.handle_cast({:test_started, test}, state)
    {:noreply, state} = Formatter.handle_cast({:test_finished, test}, state)
    state
  end

  defp test_id(%{module: module, name: name}), do: {module, name}
end
