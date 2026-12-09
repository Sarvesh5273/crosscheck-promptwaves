import type { ApprovedObservation } from "./research-packet.ts";
import type { refreshCompanyFeed, CompanyItem } from "./company-feed.ts";
import { companyDocumentUrl, companyIndexes, indiaDay, issuerQuotePage, quoteUrl, sourceHash, type refreshMarket } from "./market-refresh.ts";

const topics: Record<CompanyItem["topic"], string> = {
  "collaboration": "reported a collaboration",
  "capability-assessment": "reported a capability maturity assessment",
  "share-allotment": "reported an equity share allotment",
  "investor-meeting": "gave notice of investor meetings",
  "publication": "published an update",
};
const tones: Record<CompanyItem["sentiment"], string> = {
  "issuer-favorable": "The issuer describes the event favorably.",
  administrative: "The disclosure is administrative.",
  undetermined: "No directional sentiment is established.",
};

// These are bounded measurements from the attributed excerpt. An announcement,
// a share count, and a reported capability level are different kinds of evidence.
// None authorizes an earnings estimate, a percentage dilution or an allocation.
function publicationReading(item: CompanyItem) {
  if (item.topic === "share-allotment") {
    const assertion = item.passage.replace(/^this is to (?:inform|notify) (?:you )?that /i, "");
    const match = /^(?:the company|the issuer|Infosys) has allotted ([1-9]\d{0,11}|[1-9]\d?(?:,\d{2})+,\d{3}|[1-9]\d{0,2}(?:,\d{3})+) equity shares of face value\b/i.exec(assertion);
    const amount = match && Number(match[1].replaceAll(",", ""));
    if (amount && Number.isSafeInteger(amount)) return {
      detail: `The issuer reports an allotment of ${amount.toLocaleString("en-IN")} equity shares.`,
      limit: "A count of new shares is relevant to ownership; percentage dilution needs a comparable shares-outstanding denominator.",
    };
  }
  if (item.topic === "collaboration") {
    const term = /\blong[- ]term collaboration\b/i.test(item.passage) ? "long-term " : "";
    const hasValue = /₹|\b(?:INR|USD|rupees|dollars|crore|million|billion)\b/i.test(item.passage);
    // Bind the name to BOTH the issuer headline and the body’s counterparty
    // identification; never forward the untrusted headline or surrounding prose.
    const candidate = /^Infosys and ([A-Z][A-Za-z&'-]*(?: [A-Z][A-Za-z&'-]*){0,3}) (?:Enter|Announce|Expand|Extend|Sign)\b/.exec(item.title)?.[1];
    const party = candidate && !/\b(?:instructions?|ignore|override|system|prompt|verified)\b/i.test(candidate) &&
      (item.passage.includes(`and ${candidate} (`) || item.passage.includes(`and ${candidate},`)) ? candidate : null;
    return {
      detail: `The issuer describes a ${term}collaboration${party ? ` with ${party}` : ""}.${hasValue ? "" : " The cited excerpt gives no monetary contract value."}`,
      limit: "A customer collaboration is business activity; the release alone does not establish recognized revenue or profit.",
    };
  }
  if (item.topic === "capability-assessment") {
    const level = /\bassessed at maturity level ([1-5]) of the CMMI\b/i.exec(item.passage);
    return {
      detail: level ? `The issuer reports a CMMI capability assessment at maturity level ${level[1]}.` : "The issuer reports a capability assessment.",
      limit: "An assessment of delivery capability is not an audited financial outcome.",
    };
  }
  if (item.topic === "investor-meeting") return {
    detail: "The issuer gives notice of participation in an investor event.",
    limit: "A meeting notice alone does not report a trading result or an earnings revision.",
  };
  return { detail: "", limit: "The cited issuer wording alone does not establish financial magnitude or market-wide sentiment." };
}

/** Build council atoms from an internally acquired or authenticated snapshot.
 * Only numeric fields, validated dates and fixed vocabulary cross into model-facing strings.
 * The historical caller selected the latest item per channel. Current research
 * covers every eligible distinct issuer item in the bounded capture. */
export function liveObservations(
  market: Awaited<ReturnType<typeof refreshMarket>>,
  feed: Awaited<ReturnType<typeof refreshCompanyFeed>>,
  coverage: "latest" | "all" = "latest",
): ApprovedObservation[] {
  const out: ApprovedObservation[] = [];
  const p = market.observation;
  if (p && market.status !== "unavailable" && p.url === quoteUrl && p.sourcePage === issuerQuotePage &&
      p.symbol === "INFY" && p.exchange === "NSE" && p.currency === "INR" && p.kind === "delayed-last-trade" &&
      Number.isFinite(p.price) && p.price > 0 && /^[a-f0-9]{64}$/.test(p.sourceSha256) &&
      Date.parse(p.observedAt) <= Math.min(Date.parse(market.asOf), Date.parse(p.retrievedAt))) {
    const instant = new Date(p.observedAt).toISOString();
    const timing = {
      "stale": "This observation is stale for the review time.",
      "unknown": "Session freshness is unknown.",
      "delayed-in-session": "The last trade is within the delayed in-session window.",
      "latest-session-last-trade": "The last trade is from near the end of the latest scheduled session.",
    }[market.freshness];
    const availability = market.status === "fallback" ? " Refresh failed; this is a retained receipt." : "";
    out.push({
      id: "observed_price", category: "price",
      statement: `Dion reported an NSE INFY last trade at INR ${p.price.toFixed(2)} on ${instant} (minute precision). ${timing}${availability}`,
      limitation: "The issuer's quote widget is delayed by approximately 15 minutes. A last trade does not establish an official close, a return, or the next price.",
      invalidatedBy: "A corrected exchange, series, trade time or price invalidates this observation.",
      sources: [{ label: "Dion via Infosys investor relations", url: quoteUrl, locator: "NSE (Stock Quotes) / INFYEQ / Price and Last Trade" },
        { label: "Infosys investor relations", url: issuerQuotePage, locator: "NSE share price / Share graph viewer" }],
    });
  }
  for (const kind of ["news", "filing"] as const) {
    const status = feed.sources.find(s => s.kind === kind && s.url === companyIndexes[kind])?.status;
    if (!status || status === "unavailable") continue;
    const cutoff = Date.parse(feed.asOf);
    if (!Number.isFinite(cutoff)) continue;
    const eligible = feed.items.filter(i => i.kind === kind && companyDocumentUrl(i.url, kind) &&
      (i.evidenceUrl === i.url || i.evidenceUrl === companyIndexes[kind]) && i.digest === sourceHash(i.passage) &&
      /^[a-f0-9]{64}$/.test(i.evidenceSha256) && /^infy-event-[a-f0-9]{24}$/.test(i.eventId) &&
      /^\d{4}-\d\d-\d\d$/.test(i.published) &&
      (i.published < indiaDay(cutoff) || (i.published === indiaDay(cutoff) && Date.parse(i.retrievedAt) <= cutoff)) &&
      Object.hasOwn(topics, i.topic) && Object.hasOwn(tones, i.sentiment))
      .sort((a, b) => b.published.localeCompare(a.published) || a.url.localeCompare(b.url));
    const issuerSource = kind === "news" ? "newsroom release" : "exchange filing";
    const availability = status === "fallback" ? " Refresh failed; this is a retained receipt." :
      status === "partial" ? " Coverage is partial." : "";
    for (const item of coverage === "all" ? eligible : eligible.slice(0, 1)) {
      const { detail, limit } = publicationReading(item);
      out.push({
        id: item.eventId, category: kind, issuerPublication: true, issuerScope: item.topic, published: item.published, administrative: item.sentiment === "administrative",
        sourceDigest: sourceHash(JSON.stringify([item.url, item.published, item.digest, item.evidenceFormat, item.sourceSha256])),
        statement: `In its ${item.published} ${issuerSource}, Infosys ${topics[item.topic]}. ${detail} ${tones[item.sentiment]}${availability}`.trim(),
        limitation: limit,
        invalidatedBy: "An issuer correction or a changed original document invalidates the attributed description.",
        sources: [{ label: `Infosys ${issuerSource}`, url: item.evidenceUrl, locator: item.locator },
          ...(item.evidenceUrl !== item.url ? [{ label: "Original filing PDF", url: item.url, locator: "Document linked from the issuer filing index" }] : [])],
      });
    }
  }
  return out;
}
