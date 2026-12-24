import { notFound } from "next/navigation";
import { NoticesFixture } from "./NoticesFixture";

export default function DevNoticesPage() {
  if (process.env.NODE_ENV === "production") notFound();
  return <NoticesFixture />;
}
