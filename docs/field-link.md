# Field link with the Dan & Dor phone app

Field agents (DSRs) sell solar and other products from the **Dan & Dor app**
(dandorsolar.site) on their phones. Goods still go out on a **dispatch sheet**
here, and the sheet stays the truth about what each agent holds.

## What crosses

1. **Sheets out** — `GET /api/field-link/dispatches` (key: `FIELD_LINK_API_KEY`)
   lists open sheets (and those closed in the last 30 days) with, per line,
   issued / returned / sold here / still out. The phone app reads it every 10
   minutes and sets each agent's stock to what is still out. Returns at the
   counter therefore come off the agent's stock in the app too.

2. **Sales in** — every 10 minutes this server pulls the app's
   `/product-sales` and `/product-payments` (key: `FIELD_LINK_APP_KEY`, a Dan &
   Dor API key with "Read products and product sales") and puts each sale on
   the agent's sheet the way the **Pay** button would: the goods are marked
   sold and a real sale is written (in the day's takings, with the sheet's
   number as `dispatch_ref`). Anything not yet paid (an installment plan)
   becomes a **debt** with no due date — the app texts the customer and the
   agent collects — and each later installment the agent records in the app is
   added to that debt as a payment. Nothing is applied twice (`AppFieldSale`).

## One Staff ID in both systems

On **Issue goods**, choose **Dan & Dor DSR** and pick the person from the list.
The list comes from the phone app (`GET /api/v1/staff`), labelled by each
DSR's Staff ID (the one they log in with, e.g. `Tri004`). The sheet keeps that
ID (`agent_staff_id`), the app puts the goods on that DSR by it, and sales
from the app find the sheet by it, so the name or phone can be written any
way. An older sheet in the same name gets the ID the next time goods are
added to it. The option only shows when `FIELD_LINK_APP_KEY` works.

## Settings (Render → Environment)

| Here (ITTEK) | Value |
|---|---|
| `FIELD_LINK_API_KEY` | a long secret you make up; the same value goes into the phone app as `SHOP_API_KEY` |
| `FIELD_LINK_APP_KEY` | a key made in the Dan & Dor app: Settings → API keys, tick "Read products and product sales" |
| `PHONE_APP_API_URL` | optional, default `https://dandorsolar.site/api/v1` |
| `FIELD_LINK_PULL` | optional, `off` stops pulling sales |

In the phone app: `SHOP_API_URL = https://ittek-solution-mpjc.onrender.com/api/field-link/dispatches`
and `SHOP_API_KEY` = the same secret as `FIELD_LINK_API_KEY`.

**Matching agents:** an app sale is put on a sheet whose agent phone number (or
exact name, or account email) matches the DSR in the app, for that product,
with enough still out. Put the DSR's phone number on the sheet. A sale that
cannot be placed yet is retried every run; see `GET /api/field-link/status`
(signed-in Manager and above) or trigger one with `POST /api/field-link/sync`.
