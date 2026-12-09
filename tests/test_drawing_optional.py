"""A drawing is optional for every job type, including installation and site validation."""
from app.schemas.job import JobCreate


def test_jobs_save_without_a_drawing():
    installation = JobCreate(customer_id=1, type="installation")
    visit = JobCreate(customer_id=1, type="site_validation", slot_start="10:00", slot_end="14:00")
    assert installation.drawing_document_link is None
    assert visit.drawing_document_link is None
