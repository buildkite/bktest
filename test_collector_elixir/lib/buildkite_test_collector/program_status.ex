defmodule BuildkiteTestCollector.ProgramStatus do
  @moduledoc false

  @parents ~w(bktest/run bktest/pool/run bktest/pool/exec bktest/pool/consume)

  def error(result, state) do
    if enabled?() do
      # TestResult.name already includes the scope. OSC 7501 allows 256 Base64 bytes.
      title =
        result.name
        |> String.replace(~r/[\p{Cc}\p{Zl}\p{Zp}]+/u, " ")
        |> truncate_title()

      IO.puts(:stderr, [
        "\e]7501;state=error:id=",
        marker_id(result.id),
        ":app=exunit:title=",
        Base.encode64(title),
        ":msg=",
        Base.encode64(reason(state)),
        "\e\\",
        "Failed: ",
        title
      ])
    end
  rescue
    # A closed stderr must not stop the formatter from uploading results.
    _ in [ErlangError, ArgumentError] -> :ok
  end

  defp marker_id(uuid) do
    id = String.replace(uuid, "-", "")

    case System.get_env("BKTEST_PROGRAM_STATUS_PARENT_ID") do
      parent when parent in @parents -> parent <> "/" <> id
      _ -> id
    end
  end

  # String.byte_slice/3 isn't available on Elixir 1.16.
  defp truncate_title(<<prefix::binary-size(192), _::binary>>) do
    case :unicode.characters_to_binary(prefix) do
      {:incomplete, valid, _} -> valid
      valid -> valid
    end
  end

  defp truncate_title(title), do: title

  # Formatted failures can include assertion values and captured output.
  defp reason({:failed, [{:error, %ExUnit.AssertionError{}, _} | _]}), do: "Assertion failed"
  defp reason(_), do: "Test failed"

  defp enabled? do
    case System.get_env("BUILDKITE_PROGRAM_STATUS") do
      value when value in ~w(1 t T true TRUE True) ->
        true

      value when value in ~w(0 f F false FALSE False) ->
        false

      _ ->
        System.get_env("CI", "") == "" and System.get_env("BUILDKITE", "") == "" and
          System.get_env("TERM") != "dumb" and {:stderr, true} in :io.getopts()
    end
  end
end
