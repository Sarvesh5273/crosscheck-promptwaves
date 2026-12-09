import type { Metadata } from "next";
import ResearchWorkspace from "./research-workspace";
import "./public-workspace.css";

export const metadata: Metadata = {
  title: "Crosscheck · Public Research Desk",
  description: "Trace an Infosys research view to its sources, test a new claim, or replay the evidence as it arrived.",
};

export default async function Page({ searchParams }: {
  searchParams: Promise<{ mode?: string | string[] }>;
}) {
  const { mode } = await searchParams;
  return <ResearchWorkspace initialMode={mode === "july" || mode === "october" ? mode : "current"} />;
}
