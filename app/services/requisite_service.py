import io
import logging
from copy import copy
import json
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import List
from uuid import NAMESPACE_URL, UUID, uuid5

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload

from app.model.site_requisite import SiteRequisite
from app.model.so_detail import SODetail
from app.schemas.requisite_schema import SiteRequisiteSubmit
from app.utils.error_text import sync_error_summary
from app.utils.spreadsheet import safe_cell

logger = logging.getLogger(__name__)

REPEAT_WINDOW_MINUTES = 5


def _derived_request_ids(data, user_id: int | None, admin_id: int | None) -> list[UUID]:
    """Stable ids for the current and previous 5-minute bucket of an identical submit."""
    items = sorted(
        (
            str(getattr(item, "product_name", "")),
            str(getattr(item, "quantity", "")),
            str(getattr(item, "issue_description", None) or ""),
            str(getattr(item, "responsible_department", None) or ""),
            str(getattr(item, "component_status", None) or ""),
        )
        for item in (getattr(data, "items", None) or [])
    )
    base = json.dumps([user_id, admin_id, str(data.sales_order).strip(), items])
    bucket = int(time.time() // (REPEAT_WINDOW_MINUTES * 60))
    return [uuid5(NAMESPACE_URL, f"{base}|{b}") for b in (bucket, bucket - 1)]


class RequisiteService:
    TEMPLATE_CANDIDATES = (
        "repairorder.xlsx",
        "Repair Order (repair.order) (1).xlsx",
    )

    @staticmethod
    def _format_order_status(raw_status: str | None) -> str:
        if not raw_status:
            return ""

        status_map = {
            "draft": "Quotation",
            "sent": "Quotation Sent",
            "sale": "Confirmed",
            "done": "Locked",
            "cancel": "Cancelled",
        }
        normalized = raw_status.strip().lower()
        return status_map.get(normalized, normalized.replace("_", " ").title())

    @staticmethod
    def _normalize_header(header: str | None) -> str:
        return "".join(ch.lower() for ch in (header or "") if ch.isalnum())

    @classmethod
    def _resolve_template_path(cls) -> Path:
        root = Path(__file__).resolve().parents[2]

        for candidate in cls.TEMPLATE_CANDIDATES:
            candidate_path = root / candidate
            if candidate_path.exists():
                return candidate_path

        for path in root.glob("*.xlsx"):
            normalized = path.name.lower().replace(" ", "")
            if "repairorder" in normalized or "repair.order" in normalized:
                return path

        raise FileNotFoundError("Repair order template not found in project root")

    @staticmethod
    def _sync_to_odoo(db: Session, so_detail: SODetail) -> SODetail:
        from app.services.odoo_service import OdooService

        try:
            repair_order = OdooService.create_repair_order_for_requisite(
                sales_order=so_detail.sales_order,
                cabinet_position=so_detail.cabinet_position,
                sr_poc=so_detail.sr_poc,
                repair_reference=so_detail.repair_reference,
                expected_delivery=so_detail.expected_delivery,
                do_number=so_detail.do_number,
                items=so_detail.site_requisites,
                sync_key=so_detail.odoo_sync_key,
            )
            so_detail.odoo_repair_order_id = repair_order.get("id")
            so_detail.odoo_repair_order_name = repair_order.get("name")
            if not so_detail.repair_reference:
                so_detail.repair_reference = so_detail.odoo_repair_order_name
            so_detail.odoo_sync_status = "synced"
            so_detail.odoo_sync_error = None
            db.commit()
            db.refresh(so_detail)
            return so_detail
        except Exception as exc:
            db.rollback()
            so_detail.odoo_sync_status = "failed"
            so_detail.odoo_sync_error = sync_error_summary(exc)
            db.commit()
            logger.exception("Failed to sync requisite %s to Odoo", so_detail.id)
            raise HTTPException(
                status_code=502,
                detail=f"Requisite {so_detail.id} was saved, but the Odoo sync failed.",
            ) from exc

    @staticmethod
    def submit_site_requisite(
        db: Session,
        data: SiteRequisiteSubmit,
        user_id: int | None = None,
        admin_ids: list[int] | None = None,
        admin_id: int | None = None,
    ):
        """Submit site requisite with all bucket items."""
        from app.services.odoo_service import OdooService

        # The client key doubles as odoo_sync_key (unique, also sent to Odoo), so no new column.
        # A sender without a key (the installer app's offline queue) gets one derived from
        # who, which order and what items, per 5-minute bucket: an identical resend within
        # 5 minutes lands on the first request. The previous bucket is checked too, so a
        # resend straddling a bucket edge is still caught.
        derived = not data.client_request_id
        keys = [data.client_request_id] if data.client_request_id else _derived_request_ids(
            data, user_id, admin_id
        )
        sync_key = f"site-requisite-{keys[0].hex}"

        def _existing(key: str, newer_than: datetime | None = None):
            found = (
                db.query(SODetail)
                .options(selectinload(SODetail.site_requisites))
                .filter(SODetail.odoo_sync_key == key)
                .first()
            )
            if found is None or (newer_than and (found.created_date or datetime.min) < newer_than):
                return None
            if found.ip_user_id != user_id:
                raise HTTPException(status_code=409, detail="This request id was already used.")
            # Same key reaches Odoo, so finishing an unsynced first attempt cannot duplicate.
            if found.odoo_sync_status == "synced" and found.odoo_repair_order_id:
                return found
            return RequisiteService._sync_to_odoo(db, found)

        def _repeat():
            if not derived:
                return _existing(sync_key)
            found = _existing(sync_key)
            if found is None and len(keys) > 1:
                found = _existing(
                    f"site-requisite-{keys[1].hex}",
                    newer_than=datetime.utcnow() - timedelta(minutes=REPEAT_WINDOW_MINUTES),
                )
            return found

        if found := _repeat():
            return found

        odoo = OdooService.get_sales_order_details(data.sales_order)

        addr_parts = [
            odoo.get("address_line_1", ""),
            odoo.get("address_line_2", ""),
            odoo.get("city", ""),
            odoo.get("state", ""),
            odoo.get("pincode", ""),
        ]
        delivery_address = ", ".join(part for part in addr_parts if part)
        so_status = RequisiteService._format_order_status(odoo.get("order_state"))

        # Always create a new requisite record — one SO can have multiple submissions
        so_detail = SODetail(
            sales_order=data.sales_order,
            sr_poc=data.sr_poc,
            status="pending",
            cabinet_position=data.cabinet_position,
            ip_user_id=user_id,
            customer_name=odoo.get("customer_name", ""),
            project_name=odoo.get("project_name", ""),
            delivery_address=delivery_address,
            so_poc=odoo.get("poc") or odoo.get("client_order_ref", ""),
            so_status=so_status,
            repair_reference=data.repair_reference,
            expected_delivery=data.expected_delivery,
            do_number=data.do_number,
            odoo_sync_key=sync_key,
        )
        db.add(so_detail)
        db.flush()

        for item in data.items:
            db.add(
                SiteRequisite(
                    so_detail_id=so_detail.id,
                    product_name=item.product_name,
                    quantity=item.quantity,
                    issue_description=item.issue_description,
                    responsible_department=item.responsible_department,
                    component_status=item.component_status,
                )
            )
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            if found := _repeat():
                return found
            raise
        so_detail = (
            db.query(SODetail)
            .options(selectinload(SODetail.site_requisites))
            .filter(SODetail.id == so_detail.id)
            .first()
        )
        return RequisiteService._sync_to_odoo(db, so_detail)

    @staticmethod
    def retry_odoo_sync(db: Session, so_id: int, user_id: int | None = None, admin_ids: list[int] | None = None) -> SODetail:
        query = (
            db.query(SODetail)
            .options(selectinload(SODetail.site_requisites))
            .filter(SODetail.id == so_id)
        )
        if user_id is not None:
            query = query.filter(SODetail.ip_user_id == user_id)
        if admin_ids is not None:
            from app.model.job import Job
            query = query.filter(SODetail.sales_order.in_(db.query(Job.sales_order).filter(Job.admin_assigned.in_(admin_ids))))
        so_detail = query.first()
        if not so_detail:
            raise HTTPException(status_code=404, detail="Requisite not found")
        if so_detail.odoo_sync_status == "synced" and so_detail.odoo_repair_order_id:
            return so_detail
        return RequisiteService._sync_to_odoo(db, so_detail)

    @staticmethod
    def get_history(
        db: Session,
        limit: int = 50,
        offset: int = 0,
        user_id: int | None = None,
        admin_ids: list[int] | None = None,
    ) -> List[SODetail]:
        """Get site requisite history. Scoped to user_id when provided."""
        query = db.query(SODetail).options(selectinload(SODetail.site_requisites))
        if user_id is not None:
            query = query.filter(SODetail.ip_user_id == user_id)
        if admin_ids is not None:
            from app.model.job import Job
            query = query.filter(SODetail.sales_order.in_(db.query(Job.sales_order).filter(Job.admin_assigned.in_(admin_ids))))
        return query.order_by(SODetail.created_date.desc()).offset(offset).limit(limit).all()

    @staticmethod
    def get_history_with_odoo_states(
        db: Session,
        limit: int = 50,
        offset: int = 0,
        user_id: int | None = None,
        admin_ids: list[int] | None = None,
    ) -> List[SODetail]:
        from app.services.odoo_service import OdooService

        history = RequisiteService.get_history(db, limit, offset, user_id, admin_ids)
        states = OdooService.get_repair_order_states([
            item.odoo_repair_order_id
            for item in history
            if item.odoo_repair_order_id is not None
        ])
        for item in history:
            item.odoo_repair_order_state = states.get(item.odoo_repair_order_id)
        return history

    @staticmethod
    def get_history_by_sales_order(
        db: Session,
        sales_order: str,
        user_id: int | None = None,
        admin_ids: list[int] | None = None,
    ) -> List[SODetail]:
        """Get all requisites for a sales order. Enforces ownership when user_id is provided."""
        query = (
            db.query(SODetail)
            .options(selectinload(SODetail.site_requisites))
            .filter(SODetail.sales_order == sales_order)
        )
        if user_id is not None:
            query = query.filter(SODetail.ip_user_id == user_id)
        if admin_ids is not None:
            from app.model.job import Job
            query = query.filter(SODetail.sales_order.in_(db.query(Job.sales_order).filter(Job.admin_assigned.in_(admin_ids))))
        return query.order_by(SODetail.created_date.desc()).all()

    @staticmethod
    def update_status(db: Session, so_id: int, status: str, user_id: int | None = None, admin_ids: list[int] | None = None):
        """Update SO status."""
        query = db.query(SODetail).filter(SODetail.id == so_id)
        if user_id is not None:
            query = query.filter(SODetail.ip_user_id == user_id)
        if admin_ids is not None:
            from app.model.job import Job
            query = query.filter(SODetail.sales_order.in_(db.query(Job.sales_order).filter(Job.admin_assigned.in_(admin_ids))))
        so_detail = query.first()
        if so_detail:
            so_detail.status = status
            if status == "completed":
                so_detail.closed_date = datetime.utcnow()
            db.commit()
            db.refresh(so_detail)
            return so_detail
        return None

    @classmethod
    def generate_repair_order_xlsx(
        cls,
        db: Session,
        so_id: int,
        user_id: int | None = None,
        admin_ids: list[int] | None = None,
    ) -> bytes:
        """Generate a Repair Order xlsx for a specific requisite record."""
        from openpyxl import load_workbook

        query = (
            db.query(SODetail)
            .options(selectinload(SODetail.site_requisites))
            .filter(SODetail.id == so_id)
        )
        if user_id is not None:
            query = query.filter(SODetail.ip_user_id == user_id)
        if admin_ids is not None:
            from app.model.job import Job
            query = query.filter(SODetail.sales_order.in_(db.query(Job.sales_order).filter(Job.admin_assigned.in_(admin_ids))))
        so_detail = query.first()
        if not so_detail:
            raise HTTPException(status_code=404, detail="Requisite not found")
        sales_order = so_detail.sales_order

        workbook = load_workbook(cls._resolve_template_path())
        sheet = workbook.active

        template_row = 2 if sheet.max_row >= 2 else 1
        template_styles = {
            column_index: copy(sheet.cell(row=template_row, column=column_index)._style)
            for column_index in range(1, sheet.max_column + 1)
        }
        template_height = sheet.row_dimensions[template_row].height

        if sheet.max_row >= 2:
            sheet.delete_rows(2, sheet.max_row - 1)

        customer_name = so_detail.customer_name or ""
        project_name = so_detail.project_name or ""
        delivery_address = so_detail.delivery_address or ""
        so_poc = so_detail.so_poc or ""
        sr_poc = so_detail.sr_poc or ""
        so_status = so_detail.so_status or so_detail.status.capitalize()
        repair_reference = so_detail.repair_reference or so_detail.odoo_repair_order_name or ""
        expected_delivery = (
            so_detail.expected_delivery.strftime("%d-%m-%Y")
            if so_detail.expected_delivery
            else ""
        )
        do_number = so_detail.do_number or ""

        requisites = so_detail.site_requisites or []
        rows = requisites if requisites else [None]

        for row_index, requisite in enumerate(rows, start=2):
            is_first_row = row_index == 2
            line_item_values = {
                "partsproduct": requisite.product_name if requisite else "",
                "product": requisite.product_name if requisite else "",
                "partsdemand": (
                    float(requisite.quantity)
                    if requisite and requisite.quantity is not None
                    else ""
                ),
                "quantity": (
                    float(requisite.quantity)
                    if requisite and requisite.quantity is not None
                    else ""
                ),
                "componentstatus": (
                    (requisite.component_status or "")
                    if requisite
                    else ""
                ),
            }
            first_row_values = {
                "customer": customer_name,
                "customername": customer_name,
                "projectname": project_name,
                "repairreference": repair_reference,
                "status": so_status,
                "saleorder": sales_order,
                "salesorder": sales_order,
                "sopoc": so_poc,
                "expecteddelivery": expected_delivery,
                "deliveryaddress": delivery_address,
                "srpoc": sr_poc,
                "donumber": do_number,
            }

            for column_index in range(1, sheet.max_column + 1):
                header_key = cls._normalize_header(sheet.cell(row=1, column=column_index).value)
                if header_key in line_item_values:
                    value = line_item_values[header_key]
                elif is_first_row:
                    value = first_row_values.get(header_key, "")
                else:
                    value = ""

                cell = sheet.cell(row=row_index, column=column_index, value=safe_cell(value))
                cell._style = copy(template_styles[column_index])

            if template_height is not None:
                sheet.row_dimensions[row_index].height = template_height

        buffer = io.BytesIO()
        workbook.save(buffer)
        buffer.seek(0)
        return buffer.read()
