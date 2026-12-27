import { notFound } from "next/navigation";
import { NextFixture } from "./NextFixture";
import { NEXT_SCENARIOS } from "./nextFixtureData";

export default async function DevNextPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  if (process.env.NODE_ENV === "production") notFound();
  const { state } = await searchParams;
  const scenario = NEXT_SCENARIOS.find((name) => name === state) ?? "closed";
  return <NextFixture key={scenario} scenario={scenario} />;
}
