import sys
import xmlrpc.client
from dotenv import dotenv_values

config = dotenv_values("app/.env.test")
url = config.get("ODOO_URL")
db = config.get("ODOO_DB")
username = config.get("ODOO_USERNAME")
password = config.get("ODOO_PASSWORD")

print(f"Test URL: {url}, DB: {db}, Username: '{username}', Password: '{password}'")

try:
    common = xmlrpc.client.ServerProxy(f'{url}/xmlrpc/2/common')
    uid = common.authenticate(db, username, password, {})
    print(f"Test Odoo connected, uid: {uid}")
except Exception as e:
    print(f"Failed to connect to test Odoo: {e}")
