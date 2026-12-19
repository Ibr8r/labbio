# Merchant & supplier account (Phase: 4 account types)

## Account types — one sign-in, several roles
| Type | How it is created | Workspace |
|---|---|---|
| Individual buyer | `buyer.completeOnboarding` (from `/account/types`) | `/app` |
| Business buyer | `org.create` type `buyer_company` | `/company` |
| Service provider | `provider.saveProfile` | `/provider` |
| Merchant & supplier | `supplier.register` (org type `supplier` + owner + `supplier` role + `MAIN` warehouse + provider profile `businessType=supplier`) | `/supplier` |

The switcher shows a workspace only if the user really has it. The supplier workspace now depends on membership in an org of type `supplier`, not on a stray role. The company workspace no longer lists supplier orgs. `/account/types` (also reachable as `/start`) shows the four types; new phone sign-ups land there.

## Competition stays anonymous
A merchant competes through its provider profile, which is linked to the supplier org. Quotes, auction bids, the sealed-bid rules and the identity-leak guard are all unchanged. A quote line may reference a catalog product (`quotation_items.supplierProductId`). The server checks that the product belongs to a supplier org the quoting user belongs to (with `sales.manage`) and is active. The link is stripped from the buyer's view.

## Data (migration `0008_supplier_workspace`, additive only)
- New tables:
  - `supplier_price_tiers`: quantity breaks
  - `supplier_warehouses`
  - `supplier_stock_movements`: append-only ledger
  - `supplier_returns`
- New nullable columns:
  - `supplier_products.price / taxRatePct / brand / barcode`
  - `supplier_inventory.warehouseId`
  - `quotation_items.supplierProductId`
- Backfill: for every distinct legacy `warehouseLabel` it creates a warehouse and links the inventory rows. No table, column or row is dropped or rewritten.

Stock changes only through `applyStock`, which:
- takes a row lock
- refuses negative stock and refuses reservations above stock
- writes one movement per change

Each balance equals the sum of its movements; the integration suite checks this.

## Orders, delivery, invoices, returns
- An awarded offer becomes a project whose `providerOrgId` is the supplier org: the sales order.
- `supplier.dispatch` writes `shipment` movements against the order. It allows partial dispatches and never more than ordered.
- Delivery, contracts, invoices, payments and refunds use the existing project and billing flows.
- Returns flow:
  1. The buyer calls `requestReturn`, for no more than was dispatched.
  2. The supplier calls `decideReturn` (approve with an amount up to the order total, or reject with a reason).
  3. The supplier calls `receiveReturn`, optionally restocking into a warehouse.
  4. The supplier calls `closeReturn`.

## Staff permissions (existing org roles → supplier capabilities)
| Role | Can |
|---|---|
| owner, manager | everything, including staff and branches |
| procurement (sales) | catalog, pricing, stock, quoting, dispatch, reports |
| project_manager (warehouse/ops) | stock, dispatch, returns |
| finance | money figures, returns, pricing, reports |
| approver, reader | view and reports |
| employee | view and dispatch |

Enforced server-side in `server/domain/permissions.ts` (`SUPPLIER_CAPABILITIES`). The UI only hides buttons.

## Admin
- `/admin/organizations` shows:
  - counts per account type
  - per-supplier warehouses, open and completed orders, open returns
  - catalog moderation: archive with a reason, audited, owner notified

## Deploying to production (needs owner approval)
```bash
pnpm db:backup        # mysqldump of DATABASE_URL → backups/<db>-<timestamp>.sql.gz
pnpm db:migrate       # applies 0008_supplier_workspace
```
Restore if needed: `gunzip -c backups/<file>.sql.gz | mysql <db>`.

## Known limits
- One provider profile per user: a user who already has a service-provider profile keeps it. To quote for the new supplier org, they link that profile to the org from the business profile page.
- Quotes are submitted by the profile owner; sales staff prepare catalog and prices but cannot submit an offer in their own name for the org.
- Refund money is recorded through the existing refund flow; approving a return does not move money by itself.
