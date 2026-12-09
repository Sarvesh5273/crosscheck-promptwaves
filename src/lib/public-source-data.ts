// These are receipts for the publisher's documents, not a live feed. A row from
// a filing becomes available at EDGAR acceptance, even if the earnings call or
// the period it describes was earlier. Dates printed by EDGAR are Eastern time.
const edgar = "https://www.sec.gov/Archives/edgar/data/1067491";
const secTerms = "https://www.sec.gov/about/privacy-information";
const filingUse = "Attributed measurements, calculations, locators and short supporting excerpts. Model use covers normalized factual statements only. No artwork, full text or third-party testimonials.";
const submissions = {
  july: {
    accession: "0001067491-26-000034", publishedAt: "2026-07-23T16:08:54.000Z",
    acceptanceET: "20260723120854", bytes: 1902016,
    sha256: "27273e01fa38386ed5956ce1b3fd16eb6344a5bdade28deca33cd69a4abd0299",
  },
  october: {
    accession: "0001067491-26-000042", publishedAt: "2026-10-23T15:45:11.000Z",
    acceptanceET: "20261023114511", bytes: 648229,
    sha256: "c8a6f73f6d55d3887e849b53ed5d9cb71f295106d75c67c2594f5eca6b6ad176",
  },
  followup: {
    accession: "0001067491-26-000044", publishedAt: "2026-10-28T14:04:45.000Z",
    acceptanceET: "20261028100445", bytes: 3970723,
    sha256: "f997fc18869fa1f20967eedc3a9e004b150eca72ab55a2b7594ca7284bcb085c",
  },
} as const;

function exhibit(filing: keyof typeof submissions, number: number, start: number, end: number, sha256: string) {
  const receipt = submissions[filing];
  const dir = `${edgar}/${receipt.accession.replaceAll("-", "")}`;
  const filename = `exv99w${String(number).padStart(2, "0")}.htm`;
  return {
    id: `sec-${receipt.accession}-ex99-${number}`, publisher: "Infosys Limited via SEC EDGAR",
    publishedAt: receipt.publishedAt, url: `${dir}/${filename}`, publicationUrl: `${dir}/${receipt.accession}-index.html`,
    rawUrl: `${dir}/${receipt.accession}.txt`, rawBytes: receipt.bytes, rawSha256: receipt.sha256,
    digest: sha256, digestKind: "raw EDGAR DOCUMENT bytes" as const,
    // Half-open range, including SGML envelope and final LF. No HTML decoding or line-ending changes.
    start, end, filename, acceptanceET: receipt.acceptanceET, termsUrl: secTerms, allowedUses: filingUse,
  };
}

export const annualEuroPassage = "For the same periods, revenues denominated in the Euro represented 17.4% and 16.8% of total revenues";
const annualDir = `${edgar}/000119312526270520`;
export const publicSources = {
  julyRelease: exhibit("july", 2, 26955, 107960, "16c7d3fee98e6da0a4db1669c537c9a181bb534ccdf6ac1e0d9582a2fa27f7aa"),
  julyStatement: exhibit("july", 3, 107960, 217434, "7788b94d0f3bacb89621a90286e76296acf430802bda7053e9ccd4eab25b3bc6"),
  octoberRelease: exhibit("october", 2, 22928, 108319, "d9e437de22499ae2942fa4c60836f0386b63b0c79cf1ea08cf24d666af3ce1fa"),
  octoberStatement: exhibit("october", 3, 108319, 275943, "0768ba76dabba62709b684e1fc28d08d896d5d7147d691b689c79dc63d837d59"),
  factSheet: exhibit("followup", 4, 290079, 386095, "e6cd03622fdb1e1e872a13be39abdfe3e8c3b2ca21d28613eb9c25a912303e6f"),
  transcript: exhibit("followup", 5, 386095, 492683, "dae5e83f4640a9d5e2bab3b3ee66d6fc36b35470cfa1f2afd76bb325363a4795"),
  annual: {
    id: "sec-0001193125-26-270520-20f", publisher: "Infosys Limited via SEC EDGAR",
    publishedAt: "2026-06-15T15:03:56.000Z", url: `${annualDir}/infy-20260331.htm`,
    publicationUrl: `${annualDir}/0001193125-26-270520-index.htm`,
    // The SEC HTML was read to verify the passage and its acceptance. The raw
    // fingerprint is independently reproducible on the issuer's 375-page NSE
    // submission, whose cover explicitly identifies the enclosed SEC Form 20-F.
    rawUrl: "https://archives.nseindia.com/corporate/INFY_15062026210015_Form20F_June152026.pdf",
    rawBytes: 9700124, rawSha256: "bdd12a0d27c7f73939570c6529a99d8cfd385fa6d6a191a9e83207d7894b3ead",
    digest: "bdd12a0d27c7f73939570c6529a99d8cfd385fa6d6a191a9e83207d7894b3ead",
    digestKind: "raw issuer-filed NSE PDF enclosing the SEC Form 20-F; not the EDGAR HTML" as const,
    termsUrl: secTerms, allowedUses: filingUse,
  },
  policy: {
    id: "pib-2120509", publisher: "Press Information Bureau, Government of India",
    // PIB's posted-on line has minute precision (18:14 IST).
    publishedAt: "2025-04-09T12:44:00.000Z", url: "https://www.pib.gov.in/PressReleasePage.aspx?PRID=2120509",
    publicationUrl: "https://www.pib.gov.in/PressReleasePage.aspx?PRID=2120509&reg=48&lang=2",
    rawUrl: "https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/apr/doc202549537501.pdf",
    rawBytes: 500784, rawSha256: "0e7075dcf9c12687c49e0e012fe92484ffa05b4984215cb5f2e36e8645bdfd6d",
    digest: "0e7075dcf9c12687c49e0e012fe92484ffa05b4984215cb5f2e36e8645bdfd6d",
    digestKind: "raw PIB PDF linked by release 2120509" as const,
    termsUrl: "https://pib.gov.in/ContentPage.aspx?lang=2&menuid=19&reg=48",
    allowedUses: "Attributed PIB-owned factual text only; reproduce accurately, acknowledge PIB prominently. Excludes third-party works and graphics.",
  },
};
