"""Keep text typed by people from running as a formula when a sheet is opened."""

FORMULA_STARTS = ("=", "+", "-", "@")


def safe_cell(value):
    """A string that would start a formula gets a leading apostrophe; anything else is as is."""
    if isinstance(value, str) and value.startswith(FORMULA_STARTS):
        return "'" + value
    return value


def escape_workbook(book) -> None:
    """Make every text cell of a workbook we built safe. Not for templates with real formulas."""
    for sheet in book.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                cell.value = safe_cell(cell.value)
