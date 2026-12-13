"""Streaming CSV/XLSX lead importer with a data-hygiene pipeline.

Files are read row by row and written in batches, so memory stays flat for multi-million-row files.
"""
import asyncio
import csv
import logging
import re
import sys
from pathlib import Path
from typing import Iterator

from sqlalchemy import insert, select

from ..db import SessionLocal, utcnow
from ..models import ImportJob, Lead, Suppression

log = logging.getLogger("outreach.importer")

BATCH_SIZE = 5000
STANDARD_FIELDS = ["email", "first_name", "last_name", "company_name", "mc_number", "dot_number", "city", "state", "phone"]
FIELD_LIMITS = {"email": 320, "first_name": 200, "last_name": 200, "company_name": 300, "mc_number": 50,
                "dot_number": 50, "city": 120, "state": 120, "phone": 60}

EMAIL_RE = re.compile(
    r"^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$",
    re.IGNORECASE,
)

ROLE_LOCALPARTS = {
    "noreply", "no-reply", "no_reply", "donotreply", "do-not-reply", "do_not_reply", "abuse", "postmaster",
    "admin", "administrator", "webmaster", "hostmaster", "mailer-daemon", "mailerdaemon", "root", "bounce",
    "bounces", "spam", "nobody", "null", "devnull", "unsubscribe", "listserv", "majordomo", "security",
    "noc", "dns", "ftp", "usenet", "uucp", "www",
}

HEADER_GUESSES = {
    "email": ["email", "e-mail", "emailaddress", "email_address", "mail", "contactemail", "email1"],
    "first_name": ["firstname", "first_name", "first", "fname", "givenname", "contactfirstname"],
    "last_name": ["lastname", "last_name", "last", "lname", "surname"],
    "company_name": ["companyname", "company_name", "company", "legalname", "legal_name", "dbaname", "dba_name", "business", "businessname", "carrier", "carriername"],
    "mc_number": ["mcnumber", "mc_number", "mc", "mcmxffnumber", "docketnumber", "docket_number", "mc#"],
    "dot_number": ["dotnumber", "dot_number", "dot", "usdot", "usdotnumber", "usdot_number", "dot#"],
    "city": ["city", "phycity", "phy_city", "town", "mailingcity"],
    "state": ["state", "province", "phystate", "phy_state", "stateprovince", "region", "st"],
    "phone": ["phone", "phonenumber", "phone_number", "telephone", "tel", "mobile", "cell"],
}

DEFAULT_OPTIONS = {
    "trim_lowercase": True,
    "remove_invalid": True,
    "dedupe_email": True,
    "dedupe_mc": False,
    "dedupe_domain": False,
    "filter_role": True,
    "mx_check": False,
    "mx_action": "skip",  # skip | flag
    "check_suppression": True,
}

csv.field_size_limit(min(sys.maxsize, 2**31 - 1))


def _norm(h: str) -> str:
    return re.sub(r"[\s\-.]+", "_", h.strip().lower()).strip("_")


def slugify_var(h: str) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", h.strip().lower()).strip("_") or "field"


def guess_mapping(headers: list[str]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    normalized = {h: _norm(h) for h in headers}
    for field, guesses in HEADER_GUESSES.items():
        for h, n in normalized.items():
            if h in mapping.values():
                continue
            if n in guesses or n.replace("_", "") in guesses:
                mapping[field] = h
                break
    return mapping


def _is_xlsx(filename: str) -> bool:
    return filename.lower().endswith((".xlsx", ".xlsm"))


def _sniff_delimiter(path: Path) -> str:
    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
        sample = f.read(64 * 1024)
    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t|").delimiter
    except csv.Error:
        first = sample.splitlines()[0] if sample else ""
        return max(",;\t|", key=first.count) if first else ","


def iter_rows(path: Path, filename: str) -> Iterator[list[str]]:
    """Yield raw rows (first row = headers) without loading the file into memory."""
    if _is_xlsx(filename):
        from openpyxl import load_workbook

        wb = load_workbook(path, read_only=True, data_only=True)
        try:
            ws = wb.worksheets[0]
            for row in ws.iter_rows(values_only=True):
                yield ["" if v is None else str(v) for v in row]
        finally:
            wb.close()
    else:
        delimiter = _sniff_delimiter(path)
        with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as f:
            yield from csv.reader(f, delimiter=delimiter)


def preview_file(path: Path, filename: str, sample_size: int = 8) -> dict:
    rows = iter_rows(path, filename)
    try:
        headers = [h.strip() for h in next(rows)]
    except StopIteration:
        raise ValueError("The file is empty")
    headers = [h or f"column_{i + 1}" for i, h in enumerate(headers)]
    sample = []
    for row in rows:
        if not any(c.strip() for c in row):
            continue
        sample.append({h: (row[i] if i < len(row) else "") for i, h in enumerate(headers)})
        if len(sample) >= sample_size:
            break
    rows.close()
    return {"headers": headers, "sample": sample, "suggested_mapping": guess_mapping(headers)}


# ---------------------------------------------------------------- MX checks

class MxChecker:
    def __init__(self) -> None:
        import dns.asyncresolver

        self.resolver = dns.asyncresolver.Resolver()
        self.resolver.lifetime = 5.0
        self.resolver.timeout = 3.0
        self.cache: dict[str, bool] = {}
        self.sem = asyncio.Semaphore(50)

    async def _check(self, domain: str) -> None:
        import dns.exception
        import dns.resolver

        async with self.sem:
            try:
                answers = await self.resolver.resolve(domain, "MX")
                # RFC 7505 "null MX" (a single "." target) means the domain accepts no mail
                self.cache[domain] = any(str(r.exchange).rstrip(".") for r in answers)
                return
            except (dns.resolver.NXDOMAIN,):
                self.cache[domain] = False
                return
            except dns.resolver.NoAnswer:
                pass  # no MX: fall back to an A record (implicit MX)
            except dns.exception.DNSException:
                self.cache[domain] = True  # DNS trouble on our side: don't punish the lead
                return
            try:
                await self.resolver.resolve(domain, "A")
                self.cache[domain] = True
            except (dns.resolver.NXDOMAIN, dns.resolver.NoAnswer):
                self.cache[domain] = False
            except dns.exception.DNSException:
                self.cache[domain] = True

    async def check_many(self, domains: set[str]) -> None:
        todo = [d for d in domains if d not in self.cache]
        if todo:
            await asyncio.gather(*(self._check(d) for d in todo))


# ---------------------------------------------------------------- pipeline

def _chunks(items: list, size: int):
    for i in range(0, len(items), size):
        yield items[i:i + size]


async def run_import(job_id: int) -> None:
    async with SessionLocal() as s:
        job = await s.get(ImportJob, job_id)
        if not job or job.status not in ("queued", "processing"):
            return
        job.status = "processing"
        job.rows_processed = 0
        job.imported = 0
        job.stats = {}
        await s.commit()
        path, filename, list_id = Path(job.path), job.filename, job.list_id
        mapping = {k: v for k, v in (job.mapping or {}).items() if v}
        custom_columns = list(job.custom_columns or [])
        opts = {**DEFAULT_OPTIONS, **(job.options or {})}

    stats = {"invalid": 0, "duplicates": 0, "role_based": 0, "suppressed": 0, "no_mx": 0, "empty": 0, "flagged_no_mx": 0}
    processed = imported = 0
    seen_mc: set[str] = set()
    seen_domains: set[str] = set()
    mx = MxChecker() if opts["mx_check"] else None

    try:
        rows = iter_rows(path, filename)
        headers = [h.strip() or f"column_{i + 1}" for i, h in enumerate(await asyncio.to_thread(next, rows, []))]
        index = {h: i for i, h in enumerate(headers)}
        if mapping.get("email") not in index:
            raise ValueError("The mapped email column was not found in the file")
        field_idx = {f: index[h] for f, h in mapping.items() if f in STANDARD_FIELDS and h in index}
        custom_idx = {slugify_var(h): index[h] for h in custom_columns if h in index}

        def read_batch() -> list[list[str]]:
            batch = []
            for row in rows:
                batch.append(row)
                if len(batch) >= BATCH_SIZE:
                    break
            return batch

        while True:
            batch = await asyncio.to_thread(read_batch)
            if not batch:
                break
            processed += len(batch)

            # 1) per-row cleaning
            candidates: dict[str, dict] = {}  # keyed by email (or a unique key when not deduping)
            for n, row in enumerate(batch):
                def cell(i: int) -> str:
                    return row[i].strip() if i < len(row) and row[i] else ""

                email = row[field_idx["email"]] if field_idx["email"] < len(row) else ""
                email = email or ""
                if opts["trim_lowercase"]:
                    email = email.strip().lower()
                if not email.strip():
                    stats["empty"] += 1
                    continue
                valid = bool(EMAIL_RE.match(email.strip())) and len(email.strip()) <= 254
                if not valid and opts["remove_invalid"]:
                    stats["invalid"] += 1
                    continue
                local, _, domain = email.strip().lower().rpartition("@")
                if valid and opts["filter_role"] and local in ROLE_LOCALPARTS:
                    stats["role_based"] += 1
                    continue
                rec = {f: cell(i)[:FIELD_LIMITS[f]] for f, i in field_idx.items() if f != "email"}
                rec["email"] = email[:320]
                if len(rec.get("state", "")) <= 3:
                    rec["state"] = rec.get("state", "").upper()
                rec["custom"] = {k: cell(i)[:500] for k, i in custom_idx.items() if cell(i)}
                rec["status"] = "active" if valid else "invalid"
                rec["_domain"] = domain

                if opts["dedupe_mc"] and rec.get("mc_number"):
                    key = re.sub(r"\D", "", rec["mc_number"]) or rec["mc_number"].lower()
                    if key in seen_mc:
                        stats["duplicates"] += 1
                        continue
                    seen_mc.add(key)
                if opts["dedupe_domain"] and valid:
                    if domain in seen_domains:
                        stats["duplicates"] += 1
                        continue
                    seen_domains.add(domain)
                key = email.lower() if opts["dedupe_email"] else f"{n}:{email}"
                if key in candidates:
                    stats["duplicates"] += 1
                    continue
                candidates[key] = rec

            async with SessionLocal() as s:
                # 2) dedupe against what is already in this list
                if opts["dedupe_email"] and candidates:
                    for part in _chunks(list(candidates.keys()), 500):
                        q = select(Lead.email).where(Lead.list_id == list_id, Lead.email.in_(part))
                        for (existing,) in (await s.execute(q)).all():
                            if candidates.pop(existing.lower(), None) is not None:
                                stats["duplicates"] += 1

                # 3) global suppression list
                if opts["check_suppression"] and candidates:
                    by_email: dict[str, list[str]] = {}
                    for key, rec in candidates.items():
                        by_email.setdefault(rec["email"].strip().lower(), []).append(key)
                    for part in _chunks(list(by_email.keys()), 500):
                        q = select(Suppression.email).where(Suppression.email.in_(part))
                        for (sup,) in (await s.execute(q)).all():
                            for key in by_email.get(sup, []):
                                if candidates.pop(key, None) is not None:
                                    stats["suppressed"] += 1

                # 4) DNS MX check (cached per domain)
                if mx and candidates:
                    await mx.check_many({r["_domain"] for r in candidates.values() if r["status"] == "active"})
                    for key in list(candidates.keys()):
                        rec = candidates[key]
                        if rec["status"] != "active":
                            continue
                        ok = mx.cache.get(rec["_domain"], True)
                        rec["mx_valid"] = ok
                        if not ok:
                            if opts["mx_action"] == "flag":
                                stats["flagged_no_mx"] += 1
                            else:
                                stats["no_mx"] += 1
                                del candidates[key]

                # 5) bulk insert
                now = utcnow()
                values = []
                for rec in candidates.values():
                    rec.pop("_domain", None)
                    row_values = {f: rec.get(f, "") for f in STANDARD_FIELDS}
                    row_values.update(
                        list_id=list_id, custom=rec["custom"], status=rec["status"],
                        mx_valid=rec.get("mx_valid"), created_at=now,
                    )
                    values.append(row_values)
                if values:
                    await s.execute(insert(Lead), values)
                    imported += len(values)

                job = await s.get(ImportJob, job_id)
                job.rows_processed = processed
                job.imported = imported
                job.stats = dict(stats)
                await s.commit()
            await asyncio.sleep(0)  # let the API breathe in embedded mode

        rows.close()
        async with SessionLocal() as s:
            job = await s.get(ImportJob, job_id)
            job.status = "completed"
            job.rows_processed = processed
            job.imported = imported
            job.stats = dict(stats)
            job.finished_at = utcnow()
            await s.commit()
        path.unlink(missing_ok=True)
        log.info("Import %s finished: %s rows read, %s imported", job_id, processed, imported)
    except Exception as e:  # noqa: BLE001 - surface any failure on the job record
        log.exception("Import %s failed", job_id)
        async with SessionLocal() as s:
            job = await s.get(ImportJob, job_id)
            if job:
                job.status = "failed"
                job.error = str(e)[:2000]
                job.rows_processed = processed
                job.imported = imported
                job.stats = dict(stats)
                job.finished_at = utcnow()
                await s.commit()
