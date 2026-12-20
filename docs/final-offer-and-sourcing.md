# Best & final offer round, and materials sourcing

## Best & final offer (BAFO) round — `server/services/finalOffer.ts`
- Buyer invites 2–5 active offers on an RFQ (or a sealed request after its official opening) to give one last
  price before a deadline (1 hour – 14 days). Not for auctions. One open round at a time, at most 3 per request.
- Opening a round closes an RFQ still open for new offers. Only invited providers are notified.
- Each invited offer answers once: line unit prices/discounts (quantities, fees, scope fixed), timeline, validity,
  note. The server recomputes; the total can never go up. A version snapshot is stored.
- Award is refused while a round is open. Cancelling keeps earlier offers. The worker (`sweepDeadlines`) closes
  rounds at their deadline and tells the buyer.
- Tables (migration 0009, additive): `final_offer_rounds`, `final_offer_responses`.

## Materials sourcing — `server/services/sourcing.ts`
- A service provider requests the materials of one of its live projects from merchants & suppliers.
- It is an ordinary request created with `request.publish` + `sourcingProjectId` (type supply/rental), so offers,
  comparison, sealed bids, BAFO and award are reused; the award is the supplier's sales order.
- Only suppliers (`businessType = supplier`) are matched. Suppliers never see the project id; the project number
  or name in the text is refused. The provider's own client never sees the sourcing.
- The project's "Materials" tab shows materials awarded against the contract value.
- Column (migration 0010, additive): `service_requests.sourcingProjectId` + index.
