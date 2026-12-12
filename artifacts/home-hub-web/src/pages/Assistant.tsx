import { HouseholdChat } from "@/components/assistant/HouseholdChat";

/**
 * The HomeHub Assistant on its own page: the phone's Ask tab. Shell lays this
 * page out as a column, so the chat fills the space between the header and
 * the tab bar (and the music bar, when it's showing) and the box you type in
 * sits at the bottom, covering nothing.
 */
export default function AssistantPage() {
  return (
    <div className="flex min-h-[20rem] flex-1 flex-col">
      <HouseholdChat defaultExpanded page />
    </div>
  );
}
