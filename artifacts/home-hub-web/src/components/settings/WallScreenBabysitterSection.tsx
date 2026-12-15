import { Link } from "wouter";
import { BabysitterShowSwitch, useBabysitterInfo } from "@/components/people/BabysitterInfo";

/** Settings → Wall screen → Babysitter: the same on/off switch as People → Babysitter info, plus a way there. */
export function WallScreenBabysitterSection() {
  const { data, loadError, setShown, saveTonight } = useBabysitterInfo();
  if (loadError) return <p role="alert" className="text-sm text-destructive">{loadError}</p>;
  if (!data) return <div className="h-28 hh-bone rounded-2xl" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        A Babysitter tab with your instructions and the phone numbers you picked, with tap-to-call. It appears on the wall screen only while it's on here.
      </p>
      <BabysitterShowSwitch data={data} setShown={setShown} saveTonight={saveTonight} />
      <Link href="/people?view=babysitter" className="inline-block text-sm font-bold text-primary hover:underline">
        Edit instructions and phone numbers →
      </Link>
    </div>
  );
}
