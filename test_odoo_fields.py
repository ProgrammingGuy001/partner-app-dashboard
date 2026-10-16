import sys
from app.services.odoo_service import OdooService

try:
    print("Testing crm.lead lookup...")
    res = OdooService.execute("crm.lead", "search_read", [], ["name", "stage_id", "city", "x_studio_sales_order_1"], limit=1)
    print("crm.lead fields OK.")
except Exception as e:
    print(f"Failed crm.lead fields: {e}")

try:
    print("Testing sale.order lookup...")
    res = OdooService.execute("sale.order", "search_read", [], ["name", "state", "date_order", "partner_id", "amount_total"], limit=1)
    print("sale.order fields OK.")
except Exception as e:
    print(f"Failed sale.order fields: {e}")

try:
    print("Testing purchase.order lookup...")
    res = OdooService.execute("purchase.order", "search_read", [], ["name", "state", "partner_id", "date_approve", "amount_total"], limit=1)
    print("purchase.order fields OK.")
except Exception as e:
    print(f"Failed purchase.order fields: {e}")

try:
    print("Testing stock.picking lookup...")
    res = OdooService.execute("stock.picking", "search_read", [], ["name", "state", "origin", "partner_id", "picking_type_id", "x_site_grn_status"], limit=1)
    print("stock.picking fields OK.")
except Exception as e:
    print(f"Failed stock.picking fields: {e}")

