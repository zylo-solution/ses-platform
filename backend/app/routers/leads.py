import re
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session, iso
from ..models import ImportJob, Lead, LeadList, Suppression
from ..security import require_auth
from ..services.events import suppress
from ..services.importer import DEFAULT_OPTIONS, EMAIL_RE, STANDARD_FIELDS, preview_file
from ..tasks import enqueue_import

router = APIRouter(prefix="/api", tags=["leads"], dependencies=[Depends(require_auth)])

UPLOAD_ID_RE = re.compile(r"^[a-f0-9]{32}$")
ALLOWED_EXT = (".csv", ".txt", ".tsv", ".xlsx", ".xlsm")


def _upload_path(upload_id: str) -> Path:
    if not UPLOAD_ID_RE.match(upload_id):
        raise HTTPException(422, "Invalid upload id")
    return settings.upload_dir / f"{upload_id}.upload"


# ------------------------------------------------------------------ lists

@router.get("/lists")
async def list_lists(session: AsyncSession = Depends(get_session)):
    lists = (await session.execute(select(LeadList).order_by(LeadList.id.desc()))).scalars().all()
    counts: dict[int, dict[str, int]] = {}
    q = select(Lead.list_id, Lead.status, func.count(Lead.id)).group_by(Lead.list_id, Lead.status)
    for list_id, status, n in (await session.execute(q)).all():
        counts.setdefault(list_id, {})[status] = n
    return [
        {
            "id": l.id,
            "name": l.name,
            "created_at": iso(l.created_at),
            "total": sum(counts.get(l.id, {}).values()),
            "active": counts.get(l.id, {}).get("active", 0),
            "by_status": counts.get(l.id, {}),
        }
        for l in lists
    ]


@router.delete("/lists/{list_id}")
async def delete_list(list_id: int, session: AsyncSession = Depends(get_session)):
    lst = await session.get(LeadList, list_id)
    if not lst:
        raise HTTPException(404, "List not found")
    running = (
        await session.execute(
            select(ImportJob.id).where(ImportJob.list_id == list_id, ImportJob.status.in_(["queued", "processing"]))
        )
    ).first()
    if running:
        raise HTTPException(409, "An import into this list is still running")
    await session.execute(delete(Lead).where(Lead.list_id == list_id))
    await session.execute(delete(ImportJob).where(ImportJob.list_id == list_id))
    await session.delete(lst)
    await session.commit()
    return {"ok": True}


@router.get("/leads")
async def list_leads(
    list_id: int | None = None,
    search: str = "",
    state: str = "",
    status: str = "",
    page: int = 1,
    page_size: int = 50,
    session: AsyncSession = Depends(get_session),
):
    page, page_size = max(page, 1), min(max(page_size, 1), 200)
    conds = []
    if list_id:
        conds.append(Lead.list_id == list_id)
    if state:
        conds.append(Lead.state == state)
    if status:
        conds.append(Lead.status == status)
    if search.strip():
        term = f"%{search.strip().lower()}%"
        conds.append(Lead.email.like(term) | func.lower(Lead.company_name).like(term))
    total = (await session.execute(select(func.count(Lead.id)).where(*conds))).scalar_one()
    q = select(Lead).where(*conds).order_by(Lead.id).offset((page - 1) * page_size).limit(page_size)
    rows = (await session.execute(q)).scalars().all()
    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [
            {
                "id": r.id, "list_id": r.list_id, "email": r.email, "first_name": r.first_name,
                "last_name": r.last_name, "company_name": r.company_name, "mc_number": r.mc_number,
                "dot_number": r.dot_number, "city": r.city, "state": r.state, "phone": r.phone,
                "custom": r.custom or {}, "status": r.status, "mx_valid": r.mx_valid,
            }
            for r in rows
        ],
    }


@router.get("/leads/facets")
async def lead_facets(list_ids: str = "", session: AsyncSession = Depends(get_session)):
    """States and top cities (with counts) for the given lists; used to build segments."""
    ids = [int(x) for x in list_ids.split(",") if x.strip().isdigit()]
    if not ids:
        return {"states": [], "cities": []}
    base = [Lead.list_id.in_(ids), Lead.status == "active"]
    sq = (
        select(Lead.state, func.count(Lead.id)).where(*base, Lead.state != "")
        .group_by(Lead.state).order_by(func.count(Lead.id).desc()).limit(200)
    )
    cq = (
        select(Lead.city, func.count(Lead.id)).where(*base, Lead.city != "")
        .group_by(Lead.city).order_by(func.count(Lead.id).desc()).limit(300)
    )
    return {
        "states": [{"value": v, "count": n} for v, n in (await session.execute(sq)).all()],
        "cities": [{"value": v, "count": n} for v, n in (await session.execute(cq)).all()],
    }


# ------------------------------------------------------------------ imports

@router.post("/imports/chunk")
async def upload_chunk(
    upload_id: str = Form(...),
    index: int = Form(...),
    chunk: UploadFile = File(...),
):
    """Receives the file in sequential chunks so multi-GB files never sit in browser or server memory."""
    path = _upload_path(upload_id)
    if index > 0 and not path.exists():
        raise HTTPException(409, "Upload was not started; send chunk 0 first")
    with open(path, "wb" if index == 0 else "ab") as f:
        while True:
            data = await chunk.read(1024 * 1024)
            if not data:
                break
            f.write(data)
    return {"ok": True, "received": path.stat().st_size}


@router.post("/imports/new-upload")
async def new_upload():
    return {"upload_id": uuid.uuid4().hex}


class PreviewIn(BaseModel):
    upload_id: str
    filename: str


@router.post("/imports/preview")
async def preview_import(data: PreviewIn):
    path = _upload_path(data.upload_id)
    if not path.exists():
        raise HTTPException(404, "Upload not found")
    if not data.filename.lower().endswith(ALLOWED_EXT):
        raise HTTPException(422, "Only CSV and XLSX files are supported")
    try:
        import asyncio

        out = await asyncio.to_thread(preview_file, path, data.filename)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(422, f"Could not read the file: {e}")
    out["size_bytes"] = path.stat().st_size
    out["fields"] = STANDARD_FIELDS
    out["default_options"] = DEFAULT_OPTIONS
    return out


class StartImportIn(BaseModel):
    upload_id: str
    filename: str
    list_id: int | None = None
    list_name: str = ""
    mapping: dict[str, str]
    custom_columns: list[str] = []
    options: dict = {}


def serialize_job(j: ImportJob, list_name: str = "") -> dict:
    return {
        "id": j.id, "list_id": j.list_id, "list_name": list_name, "filename": j.filename, "status": j.status,
        "rows_processed": j.rows_processed, "imported": j.imported, "stats": j.stats or {},
        "options": j.options or {}, "error": j.error, "created_at": iso(j.created_at),
        "finished_at": iso(j.finished_at),
    }


@router.post("/imports/start")
async def start_import(data: StartImportIn, session: AsyncSession = Depends(get_session)):
    path = _upload_path(data.upload_id)
    if not path.exists():
        raise HTTPException(404, "Upload not found")
    if not data.mapping.get("email"):
        raise HTTPException(422, "Map a column to the email field")
    if data.list_id:
        lst = await session.get(LeadList, data.list_id)
        if not lst:
            raise HTTPException(404, "List not found")
    else:
        name = data.list_name.strip() or Path(data.filename).stem
        lst = (await session.execute(select(LeadList).where(LeadList.name == name))).scalars().first()
        if not lst:
            lst = LeadList(name=name[:200])
            session.add(lst)
            await session.flush()
    options = {k: data.options.get(k, v) for k, v in DEFAULT_OPTIONS.items()}
    job = ImportJob(
        list_id=lst.id, filename=data.filename[:400], path=str(path),
        mapping={k: v for k, v in data.mapping.items() if k in STANDARD_FIELDS and v},
        custom_columns=data.custom_columns, options=options, status="queued",
    )
    session.add(job)
    await session.commit()
    enqueue_import(job.id)
    return serialize_job(job, lst.name)


@router.get("/imports")
async def list_imports(session: AsyncSession = Depends(get_session)):
    q = (
        select(ImportJob, LeadList.name)
        .join(LeadList, LeadList.id == ImportJob.list_id, isouter=True)
        .order_by(ImportJob.id.desc())
        .limit(50)
    )
    return [serialize_job(j, name or "") for j, name in (await session.execute(q)).all()]


@router.get("/imports/{job_id}")
async def get_import(job_id: int, session: AsyncSession = Depends(get_session)):
    j = await session.get(ImportJob, job_id)
    if not j:
        raise HTTPException(404, "Import not found")
    lst = await session.get(LeadList, j.list_id)
    return serialize_job(j, lst.name if lst else "")


# ------------------------------------------------------------------ suppression list

@router.get("/suppressions")
async def list_suppressions(
    search: str = "", reason: str = "", page: int = 1, page_size: int = 50,
    session: AsyncSession = Depends(get_session),
):
    page, page_size = max(page, 1), min(max(page_size, 1), 200)
    conds = []
    if search.strip():
        conds.append(Suppression.email.like(f"%{search.strip().lower()}%"))
    if reason:
        conds.append(Suppression.reason == reason)
    total = (await session.execute(select(func.count(Suppression.id)).where(*conds))).scalar_one()
    by_reason = dict(
        (await session.execute(select(Suppression.reason, func.count(Suppression.id)).group_by(Suppression.reason))).all()
    )
    q = select(Suppression).where(*conds).order_by(Suppression.id.desc()).offset((page - 1) * page_size).limit(page_size)
    rows = (await session.execute(q)).scalars().all()
    return {
        "total": total, "page": page, "page_size": page_size, "by_reason": by_reason,
        "items": [
            {"id": r.id, "email": r.email, "reason": r.reason, "source": r.source, "created_at": iso(r.created_at)}
            for r in rows
        ],
    }


class SuppressIn(BaseModel):
    emails: list[str]


@router.post("/suppressions")
async def add_suppressions(data: SuppressIn, session: AsyncSession = Depends(get_session)):
    added = invalid = 0
    for raw in data.emails[:50000]:
        email = raw.strip().lower()
        if not EMAIL_RE.match(email):
            invalid += 1
            continue
        await suppress(session, email, "manual", "Added manually")
        added += 1
    await session.commit()
    return {"added": added, "invalid": invalid}


@router.delete("/suppressions/{sup_id}")
async def delete_suppression(sup_id: int, session: AsyncSession = Depends(get_session)):
    row = await session.get(Suppression, sup_id)
    if not row:
        raise HTTPException(404, "Entry not found")
    await session.delete(row)
    await session.commit()
    return {"ok": True}
