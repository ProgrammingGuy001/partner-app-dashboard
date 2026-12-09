import sys
from app.services.odoo_service import OdooService

def test_model(model):
    try:
        fields = OdooService._execute_kw(model, "fields_get", [], {"attributes": ["type"]})
        print(f"Model '{model}' exists. Number of fields: {len(fields)}")
        return fields
    except Exception as e:
        print(f"Model '{model}' error: {e}")
        return None

print("Checking models...")
sale_fields = test_model("sale.order")
if sale_fields:
    print(f"x_studio_project_name exists: {'x_studio_project_name' in sale_fields}")

picking_fields = test_model("stock.picking")

grn_fields = test_model("x_site_grn")

grn_line_fields = test_model("x_site_grn_line_86347")

repair_fields = test_model("repair.order")
if repair_fields:
    print(f"x_studio_many2one_field_3d_1j5irl101 exists: {'x_studio_many2one_field_3d_1j5irl101' in repair_fields}")
    # let's find any x_studio fields in repair.order to see what the sale order relation field is named
    x_fields = [f for f in repair_fields.keys() if f.startswith('x_')]
    print(f"x_ fields in repair.order: {x_fields}")
