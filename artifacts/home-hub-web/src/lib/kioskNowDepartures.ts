// Leaving & countdowns used to put lines in Home's "now" strip (the bus,
// "Leave by", countdowns). Home is calmer now: the bus has its full-screen
// countdown (components/kiosk/KioskDepartures.tsx) and then a small pill on
// Home's clock, "Leave by" is a pop-up and a pill (lib/kioskPopups.ts), and
// countdowns live on the Calendar tab.

/** Tapping the bus pill asks the wall screen to show its countdown again (DepartureTakeover listens). */
export const DEPARTURE_REOPEN_EVENT = "homehub:departure-reopen";
