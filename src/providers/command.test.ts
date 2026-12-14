import { expect, test } from "bun:test"
import { CommandError, commandFailure, commandText } from "./command"

test("a failure names the command, its exit code and its stderr", async () => {
  const run = commandText(["sh", "-c", "echo out; echo 'Error: Failed to parse revset' >&2; exit 3"])
  const error = await run.catch((e: unknown) => e)

  expect(error).toBeInstanceOf(CommandError)
  expect((error as CommandError).message).toBe(
    "`sh -c echo out; echo 'Error: Failed to parse revset' >&2; exit 3` exited with 3: Error: Failed to parse revset"
  )
  expect((error as CommandError).exitCode).toBe(3)
})

test("a silent failure still names the command", () => {
  expect(commandFailure(["jj", "diff", "-r", "x"], 1, "  \n")).toBe("`jj diff -r x` exited with 1")
})

test("success is the command's stdout, arguments passed as given", async () => {
  expect(await commandText(["printf", "%s|", "a b", "c;d"])).toBe("a b|c;d|")
})
