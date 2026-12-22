defmodule FailingTest do
  use ExUnit.Case, async: true
  @moduledoc false

  @moduletag fixture: true

  test "failing" do
    refute true
  end
end

defmodule MultipleErrorsTest do
  use ExUnit.Case, async: true
  @moduledoc false

  @moduletag fixture: true

  test "multiple errors" do
    raise ExUnit.MultiError,
      errors: [
        {:error, RuntimeError.exception("first"), []},
        {:error, RuntimeError.exception("second"), []}
      ]
  end
end
