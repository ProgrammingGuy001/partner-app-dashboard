import sys
from app.services.odoo_service import OdooService

try:
    print("Testing get_product_details...")
    OdooService.get_product_details(1)
    print("get_product_details OK")
except Exception as e:
    print(f"Error get_product_details: {e}")

try:
    print("Testing get_sales_order_details...")
    OdooService.get_sales_order_details("SO-123")
    print("get_sales_order_details OK")
except Exception as e:
    print(f"Error get_sales_order_details: {e}")

try:
    print("Testing lookup_crm_lead...")
    OdooService.lookup_crm_lead(1)
    print("lookup_crm_lead OK")
except Exception as e:
    print(f"Error lookup_crm_lead: {e}")

try:
    print("Testing get_purchase_vendor...")
    OdooService.get_purchase_vendor(1)
    print("get_purchase_vendor OK")
except Exception as e:
    print(f"Error get_purchase_vendor: {e}")

