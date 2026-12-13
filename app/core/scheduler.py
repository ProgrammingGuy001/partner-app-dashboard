import logging
from apscheduler.schedulers.background import BackgroundScheduler
from apscheduler.triggers.cron import CronTrigger
from app.services.attendance_autoclose import run_auto_close
from app.services.visit_notifications import run_visit_notifications
from app.database import SessionLocal
from app.utils.attendance_policy import ATTENDANCE_TIMEZONE, now_ist

logger = logging.getLogger(__name__)

scheduler = BackgroundScheduler()


def run_overnight_pause() -> None:
    from app.crud.job import pause_overnight_jobs

    with SessionLocal() as db:
        pause_overnight_jobs(db)


scheduler.add_job(
    run_overnight_pause,
    CronTrigger(hour=0, minute=0, timezone=ATTENDANCE_TIMEZONE),
    id="overnight_job_pause",
    next_run_time=now_ist(),  # Catch up if the service was offline at midnight.
    misfire_grace_time=None,
    replace_existing=True,
)

# Just past midnight IST, close any check-in the IP never closed. Timezone is
# explicit because BackgroundScheduler otherwise uses the host's local time.
scheduler.add_job(
    run_auto_close,
    CronTrigger(hour=0, minute=5, timezone=ATTENDANCE_TIMEZONE),
    id='attendance_auto_close',
    name='Auto clock-out open check-ins at midnight IST',
    replace_existing=True
)

# Customer WhatsApp notices: a visit scheduled outside a request (a job assigned its
# IP) and the hour-before reminder. Five minutes is fine either way — the reminder
# fires as soon as the slot is within the hour, and each entry is claimed once attempted.
scheduler.add_job(
    run_visit_notifications,
    CronTrigger(minute='*/5', timezone=ATTENDANCE_TIMEZONE),
    id='visit_notifications',
    name='Customer visit notices and hour-before reminders',
    replace_existing=True
)


def run_sheets_sync() -> None:
    from app.model.admin_sheet import AdminSheet
    from app.model.user import User
    from app.routes.sheets import end_sync, try_begin_sync
    from app.services.sheets.client import GspreadClient, sheets_enabled
    from app.services.sheets.sync import retire_admin_sheet, sync_admin_sheet

    if not sheets_enabled():
        return
    try:
        with SessionLocal() as db:
            user_ids = [r[0] for r in db.query(AdminSheet.user_id).all()]
        client = GspreadClient()
    except Exception:
        logger.exception("Sheets sync setup failed")
        return
    for uid in user_ids:
        if not try_begin_sync(uid):
            continue  # a manual sync is running for this admin
        try:
            with SessionLocal() as db:
                user = db.get(User, uid)
                if user is not None and user.is_active:
                    sync_admin_sheet(db, user, client)
                else:
                    retire_admin_sheet(db, uid, client)
        except Exception:
            logger.exception("Sheets sync failed for admin %s", uid)
        finally:
            end_sync(uid)


scheduler.add_job(
    run_sheets_sync,
    CronTrigger(minute='*/5', timezone=ATTENDANCE_TIMEZONE),
    id='sheets_sync',
    name='Sync admin Google Sheets (Jobs and Roster)',
    replace_existing=True
)
