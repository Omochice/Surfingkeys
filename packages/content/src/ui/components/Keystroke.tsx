import { Show } from "solid-js";
import type { Component } from "solid-js";

import { setSafeHtml } from "../setSafeHtml";

export type KeystrokeProps = {
  /** The accumulated decoded keys while a chord is being typed. Rendered as text when not `rich`. */
  text: string;
  /** The annotated candidate list shown once rich hints expand. Sanitized HTML, used when `rich`. */
  html: string;
  rich: boolean;
};

/** Keystroke hint shown at the bottom-right of the frontend iframe. */
export const Keystroke: Component<KeystrokeProps> = (props) => {
  return (
    <div class={{ expandRichHints: props.rich }}>
      <Show
        when={props.rich}
        fallback={props.text}
      >
        <span ref={setSafeHtml(() => props.html)} />
      </Show>
    </div>
  );
};
