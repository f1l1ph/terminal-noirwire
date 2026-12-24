import { notFound } from "next/navigation";
import { ExitListFixture } from "./ExitListFixture";
import { EXIT_LIST_SCENARIOS } from "./exitListScenarios";
import { TriggerFixture } from "./TriggerFixture";

export default async function DevTriggersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { notice, partial, exits, rows } = await searchParams;
  const scenario = EXIT_LIST_SCENARIOS.find((name) => name === exits);
  if (scenario) return <ExitListFixture scenario={scenario} />;
  return (
    <TriggerFixture
      withNotice={notice !== undefined}
      partial={partial !== undefined}
      withRowNotice={rows !== undefined}
    />
  );
}
