# fieldapi

Second FastAPI process for the field app (`fieldapp/`). Shares `app/`'s models,
security and services; owns only `/field/*` routes. Tables it uses are declared
in `app/model/field.py` and migrated by `app/alembic` (revision 0015+).

Run from the repo root:

    uvicorn fieldapi.main:app --port 8001 --reload
    python -m pytest fieldapi/tests -q

Production: deploy behind the same host as the old API and route `/field/*` here,
or give it its own host and add that origin to `CORS_ORIGINS` for both services.
The fieldapp origin must be in `CORS_ORIGINS` or cookie mutations get 403.
