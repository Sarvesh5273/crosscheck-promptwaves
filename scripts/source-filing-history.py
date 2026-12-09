"""Reproduce Infosys quarterly records from public SEC documents (Python 3.9+).

Default: live EDGAR HTTPS, no account. --tinyfish uses the free Fetch CLI for
SEC archive pages when direct access is blocked. --offline uses saved SEC
captures only. --cutoff DATE also runs the model on the re-extracted records.
No exchange files, private datasets, or issuer-site downloads are used.
"""

import argparse
from datetime import date, datetime
from hashlib import sha256
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from tempfile import NamedTemporaryFile
import time
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".local/forecast-review"
DATASET = ROOT / "src/lib/public-sources/forecast-history.json"
SUBMISSIONS = "https://data.sec.gov/submissions/"
DOCUMENTS = "https://www.sec.gov/Archives/edgar/data/1067491/"
DAY = r"(?:March|June|September|December) (?:30|31)"


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def utc(instant):
    return datetime.fromisoformat(instant.replace("Z", "+00:00"))


def cutoff_time(value):
    if not value:
        return None
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        return utc(value + "T23:59:59.999Z")
    require(re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})", value),
            "Cutoff needs an ISO date or a timestamp with explicit offset")
    return utc(value)


def download(url):
    time.sleep(0.2)  # Serial access under EDGAR's fair-access limit.
    request = Request(url, headers={"User-Agent": os.environ.get(
        "SEC_USER_AGENT", "Crosscheck public financial research (+https://github.com/Sarvesh5273/crosscheck-promptwaves)")})
    try:
        with urlopen(request, timeout=25) as response:
            require(response.url == url, f"Unexpected redirect for {url}")
            return response.read()
    except OSError as error:
        raise OSError(f"{url}: {error}") from error


def save(path, raw):
    path.parent.mkdir(exist_ok=True, parents=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(raw)
    os.replace(temp.name, path)


class FilingText(HTMLParser):
    """Preserve row and cell boundaries; colspan only occurs after the quarterly columns."""
    def __init__(self):
        super().__init__()
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.parts.append("\n|")

    def handle_data(self, data):
        self.parts.append(" ".join(data.split()))

    def handle_endtag(self, tag):
        if tag in ("td", "th"):
            self.parts.append("|")
        if tag == "tr":
            self.parts.append("\n")
        if tag == "table":
            self.parts.append("\n<END-OF-TABLE>\n")


def fetch_pages(urls, format):
    result = subprocess.run(["tinyfish", "fetch", "content", "get", "--format", format, *urls],
                            capture_output=True, text=True, check=True)
    payload = json.loads(result.stdout)
    require(not payload["errors"], f"SEC read failed: {payload['errors']}")
    pages = payload["results"]
    require({p["final_url"] for p in pages} == set(urls) and all(p["url"] == p["final_url"] for p in pages),
            "Unexpected SEC capture URLs")
    return pages


def sec_page(url, args, markdown_sha=None):
    require(url.startswith(DOCUMENTS), f"Not an Infosys EDGAR archive URL: {url}")
    key = sha256(url.encode()).hexdigest()
    capture = CACHE / "pages" / (key + ".json")
    raw_path = CACHE / "sec-html" / (key + ".html")
    if args.tinyfish or (args.offline and not raw_path.exists()):
        page = json.loads(capture.read_text())
        require(page["url"] == page["final_url"] == url and page["format"] == "markdown", "Unexpected SEC capture")
        if markdown_sha:
            require(sha256(page["text"].encode()).hexdigest() == markdown_sha, "SEC exhibit Markdown capture changed; review required")
        return re.sub(r"(\|[^\n]*\|)[ \t]*\n[ \t]*\n", r"\1\n<END-OF-TABLE>\n", page["text"].replace("*", ""))
    raw = raw_path.read_bytes() if args.offline else download(url)
    if not args.offline:
        save(raw_path, raw)
    page = FilingText()
    page.feed(raw.decode("utf-8"))
    return " ".join(page.parts)


def submission_rows(args, first_day):
    def read(name, path):
        if args.offline:
            return json.loads(path.read_bytes())
        if args.tinyfish:
            page, = fetch_pages([SUBMISSIONS + name], "html")
            raw = page["text"].encode()
        else:
            raw = download(SUBMISSIONS + name)
        result = json.loads(raw)
        save(path, raw)
        return result

    metadata = read("CIK0001067491.json", CACHE / "submissions.json")
    require(int(metadata["cik"]) == 1067491, "Wrong SEC issuer")
    batches = [metadata["filings"]["recent"]]
    for archive in metadata["filings"]["files"]:
        if archive["filingTo"] >= first_day:
            name = archive["name"]
            require(re.fullmatch(r"CIK0001067491-submissions-\d+\.json", name), "Unexpected SEC archive name")
            batches.append(read(name, CACHE / name))
    return {a: (b["form"][i], b["filingDate"][i], b["acceptanceDateTime"][i])
            for b in batches for i, a in enumerate(b["accessionNumber"])}


def quarterly_columns(text):
    # Never use the filing date, 6-K reportDate, table position alone, or a
    # quarterly amount imputed by subtracting YTD numbers.
    heading = re.search(r"(?:Statement|Extract) of Consolidated Audited (?:Financial )?Results of\s+"
                        r"Infosys Limited and its subsidiaries for the quarter\b.{0,100}?"
                        r"ended\s+(" + DAY + r", \d{4}),?\s+prepared in compliance with the Indian Accounting\s+"
                        r"Standards \(Ind-AS\)", " ".join(text.split()), re.I)
    require(heading, "Missing consolidated Ind-AS quarterly table title")
    # Restrict rows to the section following this specific title (fuller 6-Ks
    # can start with a standalone table). Preserve the row breaks for column years.
    section = re.split(r"Standards\s*\(Ind-AS\)", text[re.search(
        r"(?:Statement|Extract)\s+of\s+Consolidated\s+Audited\s+(?:Financial\s+)?Results", text, re.I).start():],
        maxsplit=1, flags=re.I)[1]
    require("crore" in section[:500].lower(), "No crore unit above the quarterly columns")
    start = re.search(r"(?m)^\s*\|\s*Particulars\s*\|", section, re.I)
    require(start, "Missing consolidated table column headers")
    section = section[start.start():].split("<END-OF-TABLE>", 1)[0]
    table = [[re.sub(r"\s+", " ", cell).strip() for cell in line.strip().strip("|").split("|")]
             for line in section.splitlines() if line.strip().startswith("|")]
    header = next(i for i, row in enumerate(table) if row[0].lower() == "particulars")
    labels = table[header][1:]
    years = [cell for cell in table[header+1] if re.fullmatch(r"20\d{2}", cell)]
    first_rows = table[header+1:]
    def metric(label):
        return next(r[1:] for r in first_rows if r[0].casefold() == label)
    revenue, pat = metric("revenue from operations"), metric("profit for the period")
    periods = {}
    for i, label in enumerate(labels):
        match = re.fullmatch(r"quarter ended (" + DAY + r"),(?:\s*(20\d\d))?(?:\s+audited)?", label, re.I)
        if not match:
            continue
        month_day = match[1]
        year = match[2] or years[i]
        key = datetime.strptime(f"{month_day}, {year}", "%B %d, %Y").date().isoformat()
        require(key not in periods, "Duplicate quarter in consolidated table")
        periods[key] = (int(revenue[i].replace(",", "")), int(pat[i].replace(",", "")))
    expected = datetime.strptime(heading[1], "%B %d, %Y").date().isoformat()
    require(next(iter(periods), None) == expected, "Quarter column does not match statement heading")
    return periods


def check_original(row, filings, args, dataset):
    accession = row["accession"]
    folder = DOCUMENTS + accession.replace("-", "") + "/"
    form, _, accepted = filings[accession]
    require(form == "6-K", "Original source is not a Form 6-K")
    index = " ".join(sec_page(f"{folder}{accession}-index.html", args).split())
    eastern = utc(accepted).astimezone(ZoneInfo("America/New_York")).strftime("%Y-%m-%d %H:%M:%S")
    require(re.search(r"Accepted\s+" + eastern, index) and accession in index, "EDGAR acceptance mismatch")
    exhibit = re.search(r"\|\s*FORM OF RELEASE TO STOCK EXCHANGES\s*\|\s*(exv99w\d+\.htm)\s*\|", index, re.I)
    require(exhibit, "SEC index does not identify the original results exhibit")
    url = folder + exhibit[1]
    cover = " ".join(sec_page(folder + "index.htm", args).split())
    announced = re.search(r"On ([A-Z][a-z]+ \d{1,2}, \d{4}), we announced our results of operations", cover, re.I)
    require(announced, "No original announcement date in the issuer's SEC-filed cover")
    released = datetime.strptime(announced[1], "%B %d, %Y").date().isoformat()
    earlier = {k for k, (f, d, t) in filings.items() if f in ("6-K", "6-K/A") and d >= released and t < accepted}
    # The earlier accession's page1.gif identifies an audit-committee
    # whistleblower press release, not financial results.
    excluded = {"0001067491-20-000002"} if accession == "0001067491-20-000004" else set()
    require(earlier == excluded, f"Review earlier filings before using {accession}: {earlier}")
    amounts = quarterly_columns(sec_page(url, args, dataset["secExhibitTextSha256"][accession]))
    period = next(iter(amounts))
    revenue, pat = amounts[period]
    rebuilt = dict(periodEnd=period, revenue=revenue, pat=pat, issuerReleaseDate=released, accession=accession,
                   exhibitUrl=url, secAcceptedAt=accepted)
    record = [dataset["basis"], accession, url, period, released, accepted, str(revenue), str(pat)]
    rebuilt["secRecordSha256"] = sha256("\n".join(record).encode()).hexdigest()
    require(rebuilt == row, f"Original SEC source differs from checked-in record: {period}")
    return rebuilt, amounts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--period", help="Check a single original quarter and its cited follow-up.")
    parser.add_argument("--offline", action="store_true", help="Read saved SEC captures without network access.")
    parser.add_argument("--tinyfish", action="store_true", help="Read SEC archive pages through free TinyFish Fetch.")
    parser.add_argument("--cutoff", help="Run the forecast for this cutoff after a complete SEC re-extraction.")
    args = parser.parse_args()
    require(not (args.period and args.cutoff), "--cutoff requires the complete history")
    dataset = json.loads(DATASET.read_text())
    filings = submission_rows(args, dataset["quarters"][0]["periodEnd"])
    at = cutoff_time(args.cutoff)
    rows = [q for q in dataset["quarters"] if (not args.period or q["periodEnd"] == args.period)
            and (not at or utc(filings[q["accession"]][2]) <= at)]
    require(rows or args.cutoff, "Requested quarter is outside the reviewed archive")
    followups = {}
    for row in rows:
        period = row["periodEnd"]
        followup = dataset["followupExhibits"][period]
        later_acc = followup.split("/")[-2]
        later_at = filings[f"{later_acc[:10]}-{later_acc[10:12]}-{later_acc[12:]}"][2]
        if not at or utc(later_at) <= at:
            followups[period] = (followup, later_at)
    if args.tinyfish and not args.offline:
        urls = []
        for row in rows:
            folder = DOCUMENTS + row["accession"].replace("-", "") + "/"
            urls.extend([folder + row["accession"] + "-index.html", folder + "index.htm", row["exhibitUrl"]])
            if row["periodEnd"] in followups:
                urls.append(followups[row["periodEnd"]][0])
        require(all(url.startswith(DOCUMENTS) for url in urls), "SEC archive URLs required")
        for start in range(0, len(urls), 8):
            for page in fetch_pages(urls[start:start+8], "markdown"):
                path = CACHE / "pages" / (sha256(page["url"].encode()).hexdigest() + ".json")
                save(path, json.dumps(page).encode())
    originals = {q["periodEnd"]: (q["revenue"], q["pat"]) for q in dataset["quarters"]}
    rebuilt = []
    comparisons = 0
    for row in rows:
        period = row["periodEnd"]
        try:
            original, columns = check_original(row, filings, args, dataset)
            observations = [(columns, original["exhibitUrl"], original["secAcceptedAt"])]
            if period in followups:
                followup, later_at = followups[period]
                later = quarterly_columns(sec_page(followup, args))
                require(next(iter(later)) == period, "Incorrect follow-up SEC release")
                require(later_at > original["secAcceptedAt"], "Follow-up precedes original SEC acceptance")
                observations.append((later, followup, later_at))
            for values, source, observed_at in observations:
                for observed_period, amounts in values.items():
                    if observed_period not in originals or (source == original["exhibitUrl"] and observed_period == period):
                        continue
                    if amounts != originals[observed_period]:
                        notice = dict(periodEnd=observed_period, publishedAt=observed_at, exhibitUrl=source,
                                      revenue=amounts[0], pat=amounts[1])
                        require(notice in dataset["restatements"], f"Unreviewed revision: {notice}")
                    comparisons += 1
            rebuilt.append(original)
            print(period, original["accession"], original["secAcceptedAt"], "verified")
        except (OSError, ValueError, KeyError, IndexError, StopIteration, subprocess.CalledProcessError) as error:
            raise SystemExit(f"{len(rebuilt)}/{len(rows)} verified in this run. Blocked at {period}: {error}. "
                             "Remaining quarters not verified in this run; no scores computed.") from error
    print(f"{len(rebuilt)} SEC originals; {len(followups)} later SEC releases; {comparisons} within-archive comparisons (revenue/PAT pairs).", flush=True)
    if args.cutoff:
        run = "import {computeFilingForecast} from './src/lib/filing-forecast.ts'; import {readFileSync} from 'node:fs';" \
              "console.log(JSON.stringify(computeFilingForecast(JSON.parse(readFileSync(0,'utf8')),process.argv[1]),null,2));"
        subprocess.run(["node", "--input-type=module", "-e", run, "--", args.cutoff], cwd=ROOT, check=True,
                       input=json.dumps(dict(basis=dataset["basis"], quarters=rebuilt, restatements=dataset["restatements"])),
                       text=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError) as error:
        sys.exit(f"SEC verification unavailable: {error}")
