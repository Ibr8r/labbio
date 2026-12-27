import { projectOwnerRouter } from "./services/projectOwner";
import { COOKIE_NAME } from "@shared/const";
import { requestQaRouter } from "./services/requestQa";
import { tenderRouter } from "./services/tender";
import { getSessionCookieOptions } from "./_core/cookies";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, router } from "./_core/trpc";
import { catalogRouter, cmsRouter } from "./services/catalog";
import { providerPageRouter } from "./services/providerPages";
import { spendRouter } from "./services/spendReport";
import { meRouter, buyerRouter, providerRouter, orgRouter } from "./services/onboarding";
import { requestRouter } from "./services/requests";
import { quoteRouter } from "./services/quotes";
import { auctionRouter } from "./services/auction";
import { awardRouter, contractRouter, projectRouter, billingRouter, reviewRouter, disputeRouter, supportRouter } from "./services/deals";
import { hubRouter } from "./services/transactionHub";
import { transactionRouter } from "./services/transactionStage";
import { messagingRouter, notificationRouter } from "./services/messaging";
import { adminRouter } from "./services/admin";
import { marketRouter } from "./services/marketIndex/router";
import { marketViewRouter } from "./services/marketIndex/userRouter";
import { aiRouter } from "./services/ai";
import { supplierRouter } from "./services/supplier";
import { finalOfferRouter } from "./services/finalOffer";
import { sourcingRouter } from "./services/sourcing";
import { siteRouter } from "./services/sites";
import { siteVisitRouter } from "./services/siteVisits";
import { groupRequestRouter } from "./services/groupRequests";
import { campaignRouter } from "./services/campaigns";
import { neighbourhoodOfferRouter } from "./services/neighbourhoodOffers";
import { hoodAskRouter, hoodMarketRouter } from "./services/hoodMarket";
import { buildingRouter } from "./services/buildings";
import { packageRouter } from "./services/packages";
import { maintenanceRouter } from "./services/maintenance";
import { pendingRouter } from "./services/pending";
import { askRouter } from "./services/ask";
import { companyApiRouter } from "./services/companyApi";
import { inviteRouter } from "./services/invites";
import { satisfactionRouter } from "./services/satisfaction";
import { statusRouter } from "./services/status";
import { requestTemplateRouter } from "./services/requestTemplates";
import { warrantyRouter } from "./services/warranty";
import { providerExclusionRouter } from "./services/exclusions";
import { quickSearchRouter } from "./services/quickSearch";
import { delegationRouter } from "./services/approvalDelegation";
import { opportunityAlertsRouter } from "./services/opportunityAlerts";
import { favoritesRouter } from "./services/favorites";
import { phoneAuthRouter } from "./services/auth/phoneOtp";
import { reauthRouter } from "./services/auth/reauth";
import { totpRouter } from "./services/auth/totp";
import { adminToolsRouter } from "./services/adminTools";
import { emailAuthRouter } from "./services/auth/emailOtp";
import { endCurrentSession, sessionsRouter } from "./services/auth/sessions";
import { privacyRouter } from "./services/privacy";
import { legalRouter } from "./services/legal";
import { intakeRouter } from "./services/intake";
import { monitorRouter } from "./services/monitoring";

export const appRouter = router({
  system: systemRouter,
  monitor: monitorRouter,
  auth: router({
    me: publicProcedure.query(opts => opts.ctx.user),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      await endCurrentSession(ctx.req).catch(() => undefined);
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return { success: true } as const;
    }),
    phone: phoneAuthRouter,
    email: emailAuthRouter,
    sessions: sessionsRouter,
    reauth: reauthRouter,
    totp: totpRouter,
  }),
  privacy: privacyRouter,
  legal: legalRouter,
  catalog: catalogRouter,
  providerPage: providerPageRouter,
  spend: spendRouter,
  intake: intakeRouter,
  cms: cmsRouter,
  me: meRouter,
  buyer: buyerRouter,
  provider: providerRouter,
  org: orgRouter,
  request: requestRouter,
  requestQa: requestQaRouter,
  tender: tenderRouter,
  quote: quoteRouter,
  auction: auctionRouter,
  award: awardRouter,
  contract: contractRouter,
  project: projectRouter,
  hub: hubRouter,
  transaction: transactionRouter,
  billing: billingRouter,
  review: reviewRouter,
  dispute: disputeRouter,
  support: supportRouter,
  messaging: messagingRouter,
  notification: notificationRouter,
  admin: adminRouter,
  market: marketRouter,
  marketView: marketViewRouter,
  adminTools: adminToolsRouter,
  favorites: favoritesRouter,
  ai: aiRouter,
  supplier: supplierRouter,
  finalOffer: finalOfferRouter,
  sourcing: sourcingRouter,
  site: siteRouter,
  siteVisit: siteVisitRouter,
  groupRequest: groupRequestRouter,
  campaign: campaignRouter,
  hoodOffer: neighbourhoodOfferRouter,
  hoodMarket: hoodMarketRouter,
  hoodAsk: hoodAskRouter,
  building: buildingRouter,
  servicePackage: packageRouter,
  maintenance: maintenanceRouter,
  pending: pendingRouter,
  ask: askRouter,
  companyApi: companyApiRouter,
  invite: inviteRouter,
  satisfaction: satisfactionRouter,
  status: statusRouter,
  requestTemplate: requestTemplateRouter,
  warranty: warrantyRouter,
  providerExclusion: providerExclusionRouter,
  projectOwner: projectOwnerRouter,
  search: quickSearchRouter,
  delegation: delegationRouter,
  opportunityAlerts: opportunityAlertsRouter,
});

export type AppRouter = typeof appRouter;
