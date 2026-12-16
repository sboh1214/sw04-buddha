import { chakra } from '@chakra-ui/react';

/** The supplied 돌맹 drawing. The nearest design surface chooses whether to display it. */
export function Pebble() {
  return (
    <chakra.svg
      data-mascot="dolmaeng"
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 60 48"
      display="var(--mascot-display, none)"
      w="16"
      color="fg"
      fill="currentColor"
    >
      <chakra.ellipse cx="30" cy="26" rx="27" ry="20" fill="border.emphasized" />
      <chakra.ellipse cx="25" cy="31" rx="20" ry="13" fill="fg.muted" opacity=".35" />
      <circle cx="21" cy="24" r="2.6" />
      <circle cx="39" cy="24" r="2.6" />
      <path
        d="M26 31q4 3 8 0"
        stroke="currentColor"
        strokeWidth="2"
        fill="none"
        strokeLinecap="round"
      />
    </chakra.svg>
  );
}
