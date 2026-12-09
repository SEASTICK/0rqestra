// Rules for the ⋯ help toggle (HelpToggle.jsx): a section's long how-to text is hidden until the
// person asks for it, and the button says what pressing it does.

// Help starts hidden.
export const HELP_START_OPEN = false;

export function nextHelpOpen(open) {
  return !open;
}

// The button's accessible name and state. textId is the id of the help text it shows and hides.
export function helpButtonProps(open, textId) {
  return {
    'aria-label': open ? 'Hide help' : 'Show help',
    'aria-expanded': Boolean(open),
    'aria-controls': textId,
  };
}
