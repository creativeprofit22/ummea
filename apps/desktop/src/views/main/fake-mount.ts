// Runs a container's real state, mount effects and handlers in tests, without a DOM.
import { spyOn } from "bun:test";
import * as React from "react";
import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

type Props = Record<string, unknown> & { children?: ReactNode };

function hostElements(node: ReactNode): ReactElement<Props>[] {
  if (Array.isArray(node)) return node.flatMap(hostElements);
  if (!React.isValidElement<Props>(node)) return [];
  if (typeof node.type === "function")
    return hostElements((node.type as (props: Props) => ReactNode)(node.props));
  return [node, ...hostElements(node.props.children)];
}

const textOf = (node: ReactNode): string =>
  Array.isArray(node) ? node.map(textOf).join("") : typeof node === "string" ? node : "";

/** Only the container itself may use hooks. Call restore() when done. */
export function mount(container: () => ReactElement) {
  const cells: unknown[] = [];
  const effects: (() => void)[] = [];
  let cursor = 0;
  let mounted = false;
  const useState = spyOn(React, "useState").mockImplementation(((initial: unknown) => {
    const at = cursor++;
    if (!(at in cells)) cells[at] = typeof initial === "function" ? initial() : initial;
    const set = (next: unknown) => {
      cells[at] = typeof next === "function" ? next(cells[at]) : next;
    };
    return [cells[at], set];
  }) as typeof React.useState);
  const useRef = spyOn(React, "useRef").mockImplementation(((initial: unknown) => {
    const at = cursor++;
    return (cells[at] ??= { current: initial });
  }) as typeof React.useRef);
  const useEffect = spyOn(React, "useEffect").mockImplementation((effect) => {
    if (!mounted) effects.push(effect as () => void);
  });
  const render = () => {
    cursor = 0;
    return container();
  };
  render();
  mounted = true;
  for (const effect of effects) effect();

  const find = (what: string, match: (element: ReactElement<Props>) => boolean) => {
    const found = hostElements(render()).filter(match);
    if (found.length !== 1) throw new Error(`${found.length} elements match ${what}`);
    if (found[0]!.props.disabled) throw new Error(`${what} is disabled`);
    return found[0]!.props as Record<string, (event?: unknown) => void>;
  };
  const button = (name: string) =>
    find(name, (e) => e.type === "button" && textOf(e.props.children) === name);
  return {
    html: () => renderToStaticMarkup(render()),
    click: (name: string) => button(name).onClick!(),
    type: (id: string, value: string) =>
      find(id, (e) => e.props.id === id).onChange!({ currentTarget: { value } }),
    /** Presses a form's submit button. */
    submit: (name: string) => {
      button(name);
      const owns = (e: ReactElement<Props>) =>
        hostElements(e.props.children).some(
          (child) => child.props.type === "submit" && textOf(child.props.children) === name,
        );
      find(`the form of ${name}`, (e) => e.type === "form" && owns(e)).onSubmit!({
        preventDefault: () => {},
      });
    },
    settle: () => Bun.sleep(0),
    restore: () => {
      useState.mockRestore();
      useRef.mockRestore();
      useEffect.mockRestore();
    },
  };
}
