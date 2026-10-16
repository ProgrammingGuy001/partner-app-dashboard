import sys
from app.services.odoo_service import OdooService

try:
    success = OdooService.test_connection()
    print(f"Connection success: {success}")
except Exception as e:
    print(f"Failed to connect: {e}")
