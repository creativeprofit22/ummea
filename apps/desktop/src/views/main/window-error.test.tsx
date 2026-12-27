import { expect, mock, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { WindowErrorBoundary } from "./window-error";

function boundary() {
  const onError = mock((_error: string) => {});
  const onReload = mock(() => {});
  const view = new WindowErrorBoundary({ onError, onReload, children: <p>the app</p> });
  return { view, onError };
}

test("shows the app until something fails to draw", () => {
  expect(renderToStaticMarkup(boundary().view.render())).toBe("<p>the app</p>");
});

test("a drawing error is reported and replaced by a message with a way back", () => {
  const { view, onError } = boundary();
  view.state = WindowErrorBoundary.getDerivedStateFromError();
  view.componentDidCatch(new Error("rows is undefined"));
  expect(onError).toHaveBeenCalledWith("rows is undefined");
  const markup = renderToStaticMarkup(view.render());
  expect(markup).toContain('role="alert"');
  expect(markup).toContain("Your projects are saved.");
  expect(markup).toContain(">Reload window</button>");
  expect(markup).not.toContain("rows is undefined");
});
