// A small ⋯ button that shows or hides a section's help text. The button goes next to the section title
// and the text goes under it, so useHelpToggle returns both pieces and keeps the open state for them:
//   const help = useHelpToggle('my-help', Icon);
//   <h3>Title</h3>{help.button}  ...  {help.text(<p>How it works.</p>)}
// The text stays in the page with `hidden`, so the button's aria-controls always points at it.
import React, { useState } from 'react';
import { HELP_START_OPEN, helpButtonProps, nextHelpOpen } from './help-toggle.mjs';

export function useHelpToggle(textId, Icon) {
  const [open, setOpen] = useState(HELP_START_OPEN);
  const button = <button type="button" className="help-toggle" {...helpButtonProps(open, textId)} onClick={() => setOpen(nextHelpOpen)}>
    <Icon name="more" size={14}/>
  </button>;
  const text = (children) => <div id={textId} className="help-text" hidden={!open}>{children}</div>;
  return { open, button, text };
}
