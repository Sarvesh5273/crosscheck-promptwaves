"""Verify the fixed, public ECB research record: python3 scripts/source-ecb-reference.py

Uses only the standard library and the official ECB API. --capture creates a new
record (never replaces one). Ordinary verification neither changes the receipt
time nor creates an issuance. The response bodies are processed in memory.
"""

import argparse
import csv
import hashlib
import io
import json
import os
import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlencode
from urllib.request import urlopen
from xml.etree import ElementTree


SERIES = "EXR.D.INR.EUR.SP00.A"
API = "https://data-api.ecb.europa.eu/service/data/EXR/D.INR.EUR.SP00.A"
AGENCIES = "https://data-api.ecb.europa.eu/service/codelist/ECB/CL_ORGANISATION/1.0"
START, END = date(2015, 1, 1), date(2026, 12, 9)
HORIZON = 20
RECORD = Path(__file__).resolve().parents[1] / "src/lib/public-sources/ecb-reference.json"
DECLARED = "2026-12-09T18:54:08Z"
PROTOCOL_SHA256 = "f07ef10894dfe31ee9ef078e625684a1cb7de6ea503d7fba7552af996d46a89d"

# Western Easter Sundays for the fixed 2015–26 study. TARGET closes on
# Good Friday and Easter Monday as well as the four fixed holidays below.
EASTER = dict(enumerate(
    ["04-05", "03-27", "04-16", "04-01", "04-21", "04-12",
     "04-04", "04-17", "04-09", "03-31", "04-20", "04-05"], 2015
))


def scheduled(day):
    easter = date.fromisoformat(f"{day.year}-{EASTER[day.year]}")
    return (day.weekday() < 5 and day.strftime("%m-%d") not in {"01-01", "05-01", "12-25", "12-26"}
            and day not in {easter - timedelta(days=2), easter + timedelta(days=1)})


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def download(url):
    with urlopen(url, timeout=60) as response:
        if response.status != 200 or response.geturl() != url:
            raise ValueError(f"Unexpected ECB response: {response.status} {response.geturl()}")
        body = response.read()
        receipt = {
            "url": url, "receivedAt": utc_now(), "httpDate": response.headers.get("Date"),
            "lastModified": response.headers.get("Last-Modified"),
            "bytes": len(body), "sha256": hashlib.sha256(body).hexdigest(),
        }
    return body, receipt


def get_rows(params):
    query = dict(startPeriod=START.isoformat(), endPeriod=END.isoformat(), **params, format="csvdata")
    body, receipt = download(f"{API}?{urlencode(query)}")
    fields = {
        "KEY": SERIES, "FREQ": "D", "CURRENCY": "INR", "CURRENCY_DENOM": "EUR",
        "EXR_TYPE": "SP00", "EXR_SUFFIX": "A", "UNIT": "INR", "UNIT_MULT": "0",
        "SOURCE_AGENCY": "4F0", "OBS_STATUS": "A", "TITLE": "Indian rupee/Euro ECB reference exchange rate",
    }
    rows = list(csv.DictReader(io.StringIO(body.decode("utf-8-sig")), strict=True))
    previous = None
    for row in rows:
        day = date.fromisoformat(row["TIME_PERIOD"])
        if any(row[key] != val for key, val in fields.items()) or row["OBS_CONF"] not in {"F", ""}:
            raise ValueError(f"Unreviewed dimensions, source, status or confidentiality at {day}")
        if not (START <= day <= END and scheduled(day)) or (previous is not None and day <= previous):
            raise ValueError(f"Unexpected date or order at {day}")
        if not re.fullmatch(r"\d+(?:\.\d+)?", row["OBS_VALUE"]) or Decimal(row["OBS_VALUE"]) <= 0:
            raise ValueError(f"Invalid rate at {day}")
        previous = day
    if not rows:
        raise ValueError("Empty ECB query")
    return rows, receipt


def score(outcomes):
    """Each outcome is known only after its 20th subsequent observation."""
    positives = 0
    empirical_loss = 0.0
    repeat_errors = 0
    for settled, outcome in enumerate(outcomes):
        if settled:
            p = (1 + positives) / (2 + settled)
            empirical_loss += (p - outcome) ** 2
            repeat_errors += outcomes[settled - 1] != outcome
        positives += outcome
    n = len(outcomes) - 1  # first window trains all matched methods
    if n < 1:
        raise ValueError("Not enough settled intervals for a matched score")
    return {
        "n": n, "higher": sum(outcomes[1:]), "empiricalBrier": round(empirical_loss / n, 10),
        "constantBrier": 0.25, "priorDirectionBrier": round(repeat_errors / n, 10),
    }


def study(rows):
    dates = [row["TIME_PERIOD"] for row in rows]
    values = [Decimal(row["OBS_VALUE"]) for row in rows]
    observations = set(dates)
    weekday_closures = 0
    unexpected_missing = []
    for index in range((END - START).days + 1):
        day = START + timedelta(days=index)
        if day.weekday() < 5 and day.isoformat() not in observations:
            if scheduled(day):
                unexpected_missing.append(day.isoformat())
            else:
                weekday_closures += 1

    offsets = []
    primary = {}
    for offset in range(HORIZON):
        endpoints = range(offset + HORIZON, len(rows), HORIZON)
        outcomes = [int(values[i] > values[i - HORIZON]) for i in endpoints]
        ties = [values[i] == values[i - HORIZON] for i in endpoints]
        offsets.append({"offset": offset, **score(outcomes), "scoredTies": sum(ties[1:])})
        if offset == 0:
            primary = {
                "firstScoredOrigin": dates[HORIZON], "lastSettledDate": dates[endpoints[-1]],
                "settled": len(outcomes), "higher": sum(outcomes), "ties": sum(ties),
                # Derived event labels (including the warm-up); no FX price series.
                "settledDirections": "".join(map(str, outcomes)),
                "priorDirection": outcomes[-1],
                "observationsSinceSettlement": len(rows) - 1 - endpoints[-1],
            }
    next_day = date.fromisoformat(dates[-1]) + timedelta(days=1)
    while not scheduled(next_day):
        next_day += timedelta(days=1)

    def endpoint(row):
        return {key: row[key] for key in ("TIME_PERIOD", "OBS_VALUE")}

    return {
        "coverage": {
            "requestedFrom": START.isoformat(), "requestedThrough": END.isoformat(),
            "observations": len(rows), "weekdayClosures": weekday_closures,
            "missingScheduledDates": unexpected_missing, "first": endpoint(rows[0]), "last": endpoint(rows[-1]),
        },
        "primary": primary, "offsets": offsets, "issueBefore": f"{next_day}T10:00:00.000Z",
    }


def reconstruct():
    body, agency_receipt = download(AGENCIES)
    code = ElementTree.fromstring(body).find(".//{*}Code[@id='4F0']/{*}Name[@{http://www.w3.org/XML/1998/namespace}lang='en']")
    if code is None or code.text != "European Central Bank (ECB)":
        raise ValueError("ECB organisation code 4F0 not confirmed")
    rows, series_receipt = get_rows({})
    first, first_receipt = get_rows({"firstNObservations": 1})
    last, last_receipt = get_rows({"lastNObservations": 1})
    if [rows[0]] != first or [rows[-1]] != last:
        raise ValueError("First/last rows differ from independent API boundary queries")
    return {
        "seriesKey": SERIES, "sourceAgency": code.text, "agencyCode": "4F0",
        "declaredAt": DECLARED, "protocolSha256": PROTOCOL_SHA256,
        **study(rows),
        "receipts": {"series": series_receipt, "first": first_receipt, "last": last_receipt, "agency": agency_receipt},
        "availableAt": utc_now(),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture", action="store_true")
    args = parser.parse_args()
    if args.capture and RECORD.exists():
        parser.error("Refusing to replace a reviewed receipt. Run without --capture to verify.")
    current = reconstruct()
    if args.capture:
        RECORD.parent.mkdir(parents=True, exist_ok=True)
        # Publish a complete file in one step, even if two captures race.
        with NamedTemporaryFile(mode="w", encoding="utf8", dir=RECORD.parent) as output:
            json.dump(current, output, indent=2, ensure_ascii=False, allow_nan=False)
            output.write("\n")
            output.flush()
            os.link(output.name, RECORD)
        print("Captured public research record:", RECORD)
    else:
        reviewed = json.loads(RECORD.read_text(encoding="utf8"))
        for field, value in current.items():
            if field not in {"receipts", "availableAt"} and value != reviewed[field]:
                raise ValueError(f"{field} differs from the reviewed snapshot; inspect the source vintage.")
        for key, receipt in current["receipts"].items():
            # The SDMX codelist has a new XML Prepared timestamp on retrieval.
            if key != "agency" and receipt["sha256"] != reviewed["receipts"][key]["sha256"]:
                raise ValueError(f"Official {key} response bytes changed; inspect the source vintage.")
        print("Verified ECB source, boundary rows, coverage and all 20 matched Brier reconstructions.")


if __name__ == "__main__":
    main()
