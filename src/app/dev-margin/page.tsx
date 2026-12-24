import { notFound } from "next/navigation";
import { MarginFixture } from "./MarginFixture";

export default function DevMarginPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <MarginFixture />;
}
