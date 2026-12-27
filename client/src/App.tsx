import {
  Component,
  lazy,
  Suspense,
  type ComponentType,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { reloadOnceForNewVersion, reportError } from "./lib/errorReporter";
import { Redirect, Route, Switch, useParams } from "wouter";
import { fromLegacyNewRequest } from "./lib/requestLinks";
import { AppShell } from "@/components/app/AppShell";
import { PublicLayout } from "@/components/app/PublicLayout";
import { PageSkeleton } from "@/components/app/ui";
import { StaffSecondStepGate } from "./pages/admin/StaffSecondStepGate";

/* public */
// the home page and the smart request page ship with the main bundle: they are the entry
// points of the main flow, and loading them up front saves a round trip on phones
import Home from "./pages/public/Home";
const Categories = lazy(() => import("./pages/public/Categories"));
const CategoryDetail = lazy(() => import("./pages/public/CategoryDetail"));
const ProviderPublic = lazy(() => import("./pages/public/ProviderPublic"));
const PackagesBrowse = lazy(() => import("./pages/public/Packages"));
const PackageOrder = lazy(() => import("./pages/public/Packages").then((m) => ({ default: m.PackageOrderPage })));
const GroupJoin = lazy(() => import("./pages/buyer/GroupRequest"));
const ProviderPackages = lazy(() => import("./pages/provider/Packages"));
const ProviderNeighbourhood = lazy(() => import("./pages/provider/Neighbourhood"));
const MarketAnalytics = lazy(() => import("./pages/shared/MarketAnalytics"));
const HowItWorks = lazy(() => import("./pages/public/HowItWorks"));
const Business = lazy(() => import("./pages/public/Business"));
const ProviderJoin = lazy(() => import("./pages/public/ProviderJoin"));
const SupplierJoin = lazy(() => import("./pages/public/SupplierJoin"));
const Help = lazy(() => import("./pages/public/Help"));
const CmsPage = lazy(() => import("./pages/public/CmsPage"));
const Login = lazy(() => import("./pages/public/Login"));
const DemoLogin = lazy(() => import("./pages/public/DemoLogin"));
const DemoMailbox = lazy(() => import("./pages/public/DemoMailbox"));
const NotFound = lazy(() => import("./pages/public/NotFound"));

/* buyer */
const BuyerDashboard = lazy(() => import("./pages/buyer/Dashboard"));
const RequestsList = lazy(() => import("./pages/buyer/RequestsList"));
const RequestWizard = lazy(() => import("./pages/buyer/RequestWizard"));
const RequestDetail = lazy(() => import("./pages/buyer/RequestDetail"));
const SitesPage = lazy(() => import("./pages/buyer/Sites"));

/* provider */
const ProviderDashboard = lazy(() => import("./pages/provider/Dashboard"));
const Opportunities = lazy(() => import("./pages/provider/Opportunities"));
const OpportunityDetail = lazy(() => import("./pages/provider/OpportunityDetail"));
const Auctions = lazy(() => import("./pages/provider/Auctions"));
const Quotes = lazy(() => import("./pages/provider/Quotes"));
const Sourcing = lazy(() => import("./pages/provider/Sourcing"));
const Pending = lazy(() => import("./pages/shared/Pending"));
const Transactions = lazy(() => import("./pages/shared/Transactions"));
const Notifications = lazy(() => import("./pages/shared/Notifications"));
const Neighbourhood = lazy(() => import("./pages/buyer/Neighbourhood"));
const QuoteEditor = lazy(() => import("./pages/provider/QuoteEditor"));
const Verification = lazy(() => import("./pages/provider/Verification"));
const Profile = lazy(() => import("./pages/provider/Profile"));
const Specialties = lazy(() => import("./pages/provider/Specialties"));

/* company */
const CompanyNew = lazy(() => import("./pages/company/CompanyNew"));
const CompanyHome = lazy(() => import("./pages/company/CompanyHome"));
const Members = lazy(() => import("./pages/company/Members"));
const Approvals = lazy(() => import("./pages/company/Approvals"));
const Branches = lazy(() => import("./pages/company/Branches"));
const CompanyRequests = lazy(() => import("./pages/company/CompanyRequests"));
const CompanyInvoices = lazy(() => import("./pages/company/CompanyInvoices"));
const CompanyReports = lazy(() => import("./pages/company/CompanyReports"));
const CompanyTenders = lazy(() => import("./pages/company/CompanyTenders"));
const CompanyContracts = lazy(() => import("./pages/company/CompanyContracts"));
const CompanySettings = lazy(() => import("./pages/company/CompanySettings"));
const CompanyVerification = lazy(() => import("./pages/company/CompanyVerification"));
const InviteAccept = lazy(() => import("./pages/company/InviteAccept"));

/* supplier / merchant */
const SupplierDashboard = lazy(() => import("./pages/supplier/SupplierDashboard"));
const SupplierCatalog = lazy(() => import("./pages/supplier/SupplierCatalog"));
const SupplierInventory = lazy(() => import("./pages/supplier/SupplierInventory"));
const SupplierOrders = lazy(() => import("./pages/supplier/SupplierOrders"));
const SupplierReturns = lazy(() => import("./pages/supplier/SupplierReturns"));
const SupplierReports = lazy(() => import("./pages/supplier/SupplierReports"));
const SupplierRegister = lazy(() => import("./pages/supplier/SupplierRegister"));
const AccountTypes = lazy(() => import("./pages/shared/AccountTypes"));

/* admin */
const AdminDashboard = lazy(() => import("./pages/admin/AdminDashboard"));
const AdminRequests = lazy(() => import("./pages/admin/AdminRequests"));
const AdminOrganizations = lazy(() => import("./pages/admin/AdminOrganizations"));
const AdminOperations = lazy(() => import("./pages/admin/AdminOperations"));
const MarketIndex = lazy(() => import("./pages/admin/MarketIndex"));
const AdminBroadcast = lazy(() => import("./pages/admin/AdminBroadcast"));
const AdminCampaigns = lazy(() => import("./pages/admin/AdminCampaigns"));
const VerificationQueue = lazy(() => import("./pages/admin/VerificationQueue"));
const AccountsBoard = lazy(() => import("./pages/admin/AccountsBoard"));
const VerificationDetail = lazy(() => import("./pages/admin/VerificationDetail"));
const OrgVerificationDetail = lazy(() => import("./pages/admin/OrgVerificationDetail"));
const AdminDisputes = lazy(() => import("./pages/admin/AdminDisputes"));
const AdminTickets = lazy(() => import("./pages/admin/AdminTickets"));
const Moderation = lazy(() => import("./pages/admin/Moderation"));
const Users = lazy(() => import("./pages/admin/Users"));
const Catalog = lazy(() => import("./pages/admin/Catalog"));
const Cms = lazy(() => import("./pages/admin/Cms"));
const Audit = lazy(() => import("./pages/admin/Audit"));
const AdminErrors = lazy(() => import("./pages/admin/AdminErrors"));
const Flags = lazy(() => import("./pages/admin/Flags"));
const AdminSettings = lazy(() => import("./pages/admin/Settings"));
const AdminSecurity = lazy(() => import("./pages/admin/StaffSecurity"));
const AdminSuspicious = lazy(() => import("./pages/admin/Suspicious"));
const AdminEmailTemplates = lazy(() => import("./pages/admin/EmailTemplates"));
const AdminAI = lazy(() => import("./pages/admin/AI"));

/* shared post-award views (both workspaces): loaded on demand, not in the first bundle */
const AuctionRoom = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.AuctionRoom })));
const ContractDetail = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.ContractDetail })));
const ContractsList = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.ContractsList })));
const DisputeDetail = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.DisputeDetail })));
const DisputesList = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.DisputesList })));
const InvoiceDetail = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.InvoiceDetail })));
const InvoicesList = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.InvoicesList })));
const MessagesView = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.MessagesView })));
const ProjectDetail = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.ProjectDetail })));
const MyWarranties = lazy(() => import("./pages/shared/Warranty").then((m) => ({ default: () => <m.MyWarranties base={window.location.pathname.startsWith("/company") ? "/company" : window.location.pathname.startsWith("/provider") ? "/provider" : window.location.pathname.startsWith("/supplier") ? "/supplier" : "/app"} /> })));
const ProjectsList = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.ProjectsList })));
const SupportDetail = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.SupportDetail })));
const SupportList = lazy(() => import("./pages/shared/DealsViews").then((m) => ({ default: m.SupportList })));

const Fallback = () => (
  <div className="p-4 lg:p-8">
    <PageSkeleton />
  </div>
);

type AppErrorBoundaryState = { hasError: boolean };

class AppErrorBoundary extends Component<
  { children: ReactNode },
  AppErrorBoundaryState
> {
  state: AppErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): AppErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportError("render", error, info.componentStack ?? undefined);
    // a new version was deployed while this tab was open: load it instead of showing the error page
    reloadOnceForNewVersion(error);
    if (import.meta.env.DEV) {
      console.error("[UI render error]", error, info.componentStack);
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    const arabic = document.documentElement.dir === "rtl";
    return (
      <main
        className="flex min-h-[60vh] items-center justify-center px-4 py-16 text-center"
        dir={arabic ? "rtl" : "ltr"}
      >
        <section className="surface w-full max-w-lg space-y-4 p-6" role="alert">
          <h1 className="text-xl font-bold">
            {arabic ? "حدث خطأ غير متوقع" : "Something went wrong"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {arabic
              ? "تعذر عرض هذه الصفحة. أعد المحاولة، وإذا استمرت المشكلة أعد تحميل الموقع."
              : "This page could not be displayed. Try again, or reload the site if the problem continues."}
          </p>
          <button
            type="button"
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            onClick={() => window.location.reload()}
          >
            {arabic ? "إعادة تحميل الصفحة" : "Reload page"}
          </button>
        </section>
      </main>
    );
  }
}

function pub(C: ComponentType) {
  return function PublicPage() {
    return (
      <PublicLayout>
        <Suspense fallback={<div className="min-h-[100svh]"><Fallback /></div>}>
          <C />
        </Suspense>
      </PublicLayout>
    );
  };
}

function area(Inner: ComponentType) {
  return function PrivateArea() {
    return (
      <AppShell>
        <Suspense fallback={<Fallback />}>
          <Inner />
        </Suspense>
      </AppShell>
    );
  };
}

const HomePage = pub(Home);
const CategoriesPage = pub(Categories);
const CategoryDetailPage = pub(CategoryDetail);
const ProviderPublicPage = pub(ProviderPublic);
const PackagesBrowsePage = pub(PackagesBrowse);
const PackageOrderPage = pub(PackageOrder);
const GroupJoinPage = pub(GroupJoin);
const HowItWorksPage = pub(HowItWorks);
const BusinessPage = pub(Business);
const ProviderJoinPage = pub(ProviderJoin);
const SupplierJoinPage = pub(SupplierJoin);
const HelpPage = pub(Help);
const CmsPagePage = pub(CmsPage);
const LoginPage = pub(Login);
// E2E-P1: the request page is its own file; opened directly, it starts loading with the app, not after it
const loadSmartRequest = () => import("./pages/public/SmartRequest");
if (typeof window !== "undefined" && window.location.pathname.startsWith("/request")) void loadSmartRequest();
const SmartRequestPage = pub(lazy(loadSmartRequest));
const DemoLoginPage = pub(DemoLogin);
const DemoMailboxPage = pub(DemoMailbox);
const InvitePage = pub(InviteAccept);
const JoinPage = pub(lazy(() => import("./pages/public/JoinInvite")));
const StatusPage = pub(lazy(() => import("./pages/public/Status")));
const NotFoundPage = pub(NotFound);

const NotificationSettings = lazy(() => import("./pages/shared/NotificationSettings"));
const PhoneSettings = lazy(() => import("./pages/shared/PhoneSettings"));
const PhotoSettings = lazy(() => import("./pages/shared/PhotoSettings"));
const DeviceSettings = lazy(() => import("./pages/shared/DeviceSettings"));
const PrivacySettings = lazy(() => import("./pages/shared/PrivacySettings"));
const InviteSettings = lazy(() => import("./pages/shared/InviteSettings"));
const AccountArea = area(function AccountRoutes() {
  return (
    <Switch>
      <Route path="/account/notifications" component={NotificationSettings} />
      <Route path="/account/photo" component={PhotoSettings} />
      <Route path="/account/phone" component={PhoneSettings} />
      <Route path="/account/devices" component={DeviceSettings} />
      <Route path="/account/privacy" component={PrivacySettings} />
      <Route path="/account/invite" component={InviteSettings} />
      <Route path="/account/types" component={AccountTypes} />
      <Route>
        <Redirect to="/account/notifications" />
      </Route>
    </Switch>
  );
});

const BuyerArea = area(function BuyerRoutes() {
  return (
    <Switch>
      <Route path="/app" component={BuyerDashboard} />
      {/* D1: kept on purpose: old bookmarks and emails from before the assistant was removed land on the dashboard, not on a 404; nothing in the app links here */}
      <Route path="/app/ai">{() => <Redirect to="/app" replace />}</Route>
      <Route path="/app/pending" component={Pending} />
      <Route path="/app/transactions" component={Transactions} />
      <Route path="/app/notifications" component={Notifications} />
      <Route path="/app/neighbourhood" component={Neighbourhood} />
      <Route path="/app/market" component={MarketAnalytics} />
      <Route path="/app/market/:categoryId" component={MarketAnalytics} />
      <Route path="/app/requests" component={RequestsList} />
      {/* one way to create a request: the smart request (the full form edits a saved request) */}
      <Route path="/app/requests/new">{() => <Redirect to={fromLegacyNewRequest(window.location.search)} replace />}</Route>
      <Route path="/app/requests/:id/edit" component={RequestWizard} />
      <Route path="/app/requests/:id" component={RequestDetail} />
      <Route path="/app/projects" component={() => <ProjectsList scope="buyer" />} />
      <Route path="/app/warranties" component={MyWarranties} />
      <Route path="/app/sites" component={SitesPage} />
      <Route path="/app/projects/:id" component={ProjectDetailRoute} />
      <Route path="/app/contracts" component={() => <ContractsList scope="buyer" />} />
      <Route path="/app/contracts/:id" component={ContractDetailRoute} />
      <Route path="/app/invoices" component={() => <InvoicesList scope="buyer" />} />
      <Route path="/app/invoices/:id" component={InvoiceDetailRoute} />
      <Route path="/app/disputes" component={DisputesList} />
      <Route path="/app/disputes/:id" component={DisputeDetailRoute} />
      <Route path="/app/support" component={SupportList} />
      <Route path="/app/support/:id" component={SupportDetailRoute} />
      <Route path="/app/messages" component={MessagesRoute} />
      <Route path="/app/messages/:id" component={MessagesRoute} />
      <Route>
        <Redirect to="/app" />
      </Route>
    </Switch>
  );
});

const ProviderArea = area(function ProviderRoutes() {
  return (
    <Switch>
      <Route path="/provider" component={ProviderDashboard} />
      <Route path="/provider/ai">{() => <Redirect to="/provider" replace />}</Route>
      <Route path="/provider/opportunities" component={Opportunities} />
      <Route path="/provider/opportunities/:id" component={OpportunityDetail} />
      <Route path="/provider/auctions" component={Auctions} />
      <Route path="/provider/quote/:requestId" component={QuoteEditor} />
      <Route path="/provider/pending" component={Pending} />
      <Route path="/provider/transactions" component={Transactions} />
      <Route path="/provider/notifications" component={Notifications} />
      <Route path="/provider/quotes" component={Quotes} />
      <Route path="/provider/sourcing" component={Sourcing} />
      <Route path="/provider/packages" component={ProviderPackages} />
      <Route path="/provider/neighbourhood" component={ProviderNeighbourhood} />
      <Route path="/provider/market" component={MarketAnalytics} />
      <Route path="/provider/market/:categoryId" component={MarketAnalytics} />
      <Route path="/provider/projects" component={() => <ProjectsList scope="provider" />} />
      <Route path="/provider/warranties" component={MyWarranties} />
      <Route path="/provider/projects/:id" component={ProjectDetailRoute} />
      <Route path="/provider/contracts" component={() => <ContractsList scope="provider" />} />
      <Route path="/provider/contracts/:id" component={ContractDetailRoute} />
      <Route path="/provider/invoices" component={() => <InvoicesList scope="provider" />} />
      <Route path="/provider/invoices/:id" component={InvoiceDetailRoute} />
      <Route path="/provider/disputes" component={DisputesList} />
      <Route path="/provider/disputes/:id" component={DisputeDetailRoute} />
      <Route path="/provider/support" component={SupportList} />
      <Route path="/provider/support/:id" component={SupportDetailRoute} />
      <Route path="/provider/messages" component={MessagesRoute} />
      <Route path="/provider/messages/:id" component={MessagesRoute} />
      <Route path="/provider/verification" component={Verification} />
      <Route path="/provider/profile" component={Profile} />
      <Route path="/provider/specialties" component={Specialties} />
      <Route>
        <Redirect to="/provider" />
      </Route>
    </Switch>
  );
});

const CompanyArea = area(function CompanyRoutes() {
  return (
    <Switch>
      <Route path="/company" component={CompanyHome} />
      <Route path="/company/ai">{() => <Redirect to="/company" replace />}</Route>
      <Route path="/company/new" component={CompanyNew} />
      <Route path="/company/members" component={Members} />
      <Route path="/company/approvals" component={Approvals} />
      <Route path="/company/pending" component={Pending} />
      <Route path="/company/transactions" component={Transactions} />
      <Route path="/company/notifications" component={Notifications} />
      <Route path="/company/branches" component={Branches} />
      <Route path="/company/requests" component={CompanyRequests} />
      <Route path="/company/requests/new">{() => <Redirect to={fromLegacyNewRequest(window.location.search)} replace />}</Route>
      <Route path="/company/requests/:id/edit" component={RequestWizard} />
      <Route path="/company/requests/:id" component={RequestDetail} />
      <Route path="/company/projects" component={() => <ProjectsList scope="buyer" />} />
      <Route path="/company/warranties" component={MyWarranties} />
      <Route path="/company/market" component={MarketAnalytics} />
      <Route path="/company/market/:categoryId" component={MarketAnalytics} />
      <Route path="/company/projects/:id" component={ProjectDetailRoute} />
      <Route path="/company/contracts" component={CompanyContracts} />
      <Route path="/company/contracts/:id" component={ContractDetailRoute} />
      <Route path="/company/invoices" component={CompanyInvoices} />
      <Route path="/company/invoices/:id" component={InvoiceDetailRoute} />
      <Route path="/company/disputes" component={DisputesList} />
      <Route path="/company/disputes/:id" component={DisputeDetailRoute} />
      <Route path="/company/messages" component={MessagesRoute} />
      <Route path="/company/messages/:id" component={MessagesRoute} />
      <Route path="/company/support" component={SupportList} />
      <Route path="/company/support/:id" component={SupportDetailRoute} />
      <Route path="/company/reports" component={CompanyReports} />
      <Route path="/company/tenders" component={CompanyTenders} />
      <Route path="/company/settings" component={CompanySettings} />
      <Route path="/company/verification" component={CompanyVerification} />
      <Route>
        <Redirect to="/company" />
      </Route>
    </Switch>
  );
});

const SupplierArea = area(function SupplierRoutes() {
  return (
    <Switch>
      <Route path="/supplier" component={SupplierDashboard} />
      <Route path="/supplier/register" component={SupplierRegister} />
      <Route path="/supplier/opportunities" component={Opportunities} />
      <Route path="/supplier/opportunities/:id" component={OpportunityDetail} />
      <Route path="/supplier/auctions" component={Auctions} />
      <Route path="/supplier/quote/:requestId" component={QuoteEditor} />
      <Route path="/supplier/pending" component={Pending} />
      <Route path="/supplier/transactions" component={Transactions} />
      <Route path="/supplier/notifications" component={Notifications} />
      <Route path="/supplier/quotes" component={Quotes} />
      <Route path="/supplier/catalog" component={SupplierCatalog} />
      <Route path="/supplier/market" component={MarketAnalytics} />
      <Route path="/supplier/market/:categoryId" component={MarketAnalytics} />
      <Route path="/supplier/inventory" component={SupplierInventory} />
      <Route path="/supplier/orders" component={SupplierOrders} />
      <Route path="/supplier/projects" component={() => <ProjectsList scope="provider" />} />
      <Route path="/supplier/projects/:id" component={ProjectDetailRoute} />
      <Route path="/supplier/contracts" component={() => <ContractsList scope="provider" />} />
      <Route path="/supplier/contracts/:id" component={ContractDetailRoute} />
      <Route path="/supplier/invoices" component={() => <InvoicesList scope="provider" />} />
      <Route path="/supplier/invoices/:id" component={InvoiceDetailRoute} />
      <Route path="/supplier/returns" component={SupplierReturns} />
      <Route path="/supplier/warranties" component={MyWarranties} />
      <Route path="/supplier/reports" component={SupplierReports} />
      <Route path="/supplier/staff" component={Members} />
      <Route path="/supplier/company" component={CompanySettings} />
      <Route path="/supplier/branches" component={Branches} />
      <Route path="/supplier/messages" component={MessagesRoute} />
      <Route path="/supplier/messages/:id" component={MessagesRoute} />
      <Route path="/supplier/disputes" component={DisputesList} />
      <Route path="/supplier/disputes/:id" component={DisputeDetailRoute} />
      <Route path="/supplier/support" component={SupportList} />
      <Route path="/supplier/support/:id" component={SupportDetailRoute} />
      <Route path="/supplier/verification" component={CompanyVerification} />
      <Route path="/supplier/profile" component={Profile} />
      <Route path="/supplier/specialties" component={Specialties} />
      <Route>
        <Redirect to="/supplier" />
      </Route>
    </Switch>
  );
});

const AdminArea = area(function AdminRoutes() {
  return (
    <StaffSecondStepGate>
    <Switch>
      <Route path="/admin" component={AdminDashboard} />
      <Route path="/admin/requests" component={AdminRequests} />
      <Route path="/admin/organizations" component={AdminOrganizations} />
      <Route path="/admin/operations" component={AdminOperations} />
      <Route path="/admin/market-index" component={MarketIndex} />
      <Route path="/admin/broadcast" component={AdminBroadcast} />
      <Route path="/admin/campaigns" component={AdminCampaigns} />
      <Route path="/admin/accounts" component={AccountsBoard} />
      <Route path="/admin/verification" component={VerificationQueue} />
      <Route path="/admin/verification/org/:id" component={OrgVerificationDetail} />
      <Route path="/admin/verification/:id" component={VerificationDetail} />
      <Route path="/admin/disputes" component={AdminDisputes} />
      <Route path="/admin/disputes/:id" component={AdminDisputes} />
      <Route path="/admin/tickets" component={AdminTickets} />
      <Route path="/admin/tickets/:id" component={AdminTickets} />
      <Route path="/admin/moderation" component={Moderation} />
      <Route path="/admin/users" component={Users} />
      <Route path="/admin/catalog" component={Catalog} />
      <Route path="/admin/catalog/:id" component={Catalog} />
      <Route path="/admin/cms" component={Cms} />
      <Route path="/admin/audit" component={Audit} />
      <Route path="/admin/errors" component={AdminErrors} />
      <Route path="/admin/flags" component={Flags} />
      <Route path="/admin/settings" component={AdminSettings} />
      <Route path="/admin/security" component={AdminSecurity} />
      <Route path="/admin/suspicious" component={AdminSuspicious} />
      <Route path="/admin/email-templates" component={AdminEmailTemplates} />
      <Route path="/admin/ai" component={AdminAI} />
      <Route>
        <Redirect to="/admin" />
      </Route>
    </Switch>
    </StaffSecondStepGate>
  );
});

/* param adapters so shared views stay prop-explicit */
function ProjectDetailRoute() {
  return <ParamView>{({ id }) => <ProjectDetail id={id} scope={scopeFromPath()} />}</ParamView>;
}
function ContractDetailRoute() {
  return <ParamView>{({ id }) => <ContractDetail id={id} scope={scopeFromPath()} />}</ParamView>;
}
function InvoiceDetailRoute() {
  return <ParamView>{({ id }) => <InvoiceDetail id={id} scope={scopeFromPath()} />}</ParamView>;
}
function DisputeDetailRoute() {
  return <ParamView>{({ id }) => <DisputeDetail id={id} />}</ParamView>;
}
function SupportDetailRoute() {
  return <ParamView>{({ id }) => <SupportDetail id={id} />}</ParamView>;
}
function MessagesRoute() {
  return <ParamView optional>{({ id }) => <MessagesView conversationId={id} />}</ParamView>;
}

function scopeFromPath(): "buyer" | "provider" {
  return /^\/(provider|supplier)(\/|$)/.test(window.location.pathname) ? "provider" : "buyer";
}
function ParamView({ children, optional }: { children: (p: { id: string }) => ReactNode; optional?: boolean }) {
  const params = useParams<{ id?: string }>();
  const id = params.id ?? "";
  if (!id && !optional) return null;
  return <>{children({ id })}</>;
}

export { AuctionRoom };

export default function App() {
  return (
    <AppErrorBoundary>
      <Switch>
      <Route path="/" component={HomePage} />
      <Route path="/categories" component={CategoriesPage} />
      <Route path="/categories/:slug" component={CategoryDetailPage} />
      <Route path="/categories/:slug/:place" component={CategoryDetailPage} />
      <Route path="/how-it-works" component={HowItWorksPage} />
      <Route path="/business" component={BusinessPage} />
      <Route path="/providers/join" component={ProviderJoinPage} />
      <Route path="/providers/:id" component={ProviderPublicPage} />
      <Route path="/packages" component={PackagesBrowsePage} />
      <Route path="/packages/:id" component={PackageOrderPage} />
      <Route path="/group/:code" component={GroupJoinPage} />
      <Route path="/suppliers/join" component={SupplierJoinPage} />
      <Route path="/suppliers">{() => <Redirect to="/suppliers/join" />}</Route>
      <Route path="/help" component={HelpPage} />
      <Route path="/faq" component={HelpPage} />
      <Route path="/page/:slug" component={CmsPagePage} />
      <Route path="/login" component={LoginPage} />
      <Route path="/request" component={SmartRequestPage} />
      <Route path="/login/" component={LoginPage} />
      <Route path="/dev/demo" component={DemoLoginPage} />
      <Route path="/dev/mailbox" component={DemoMailboxPage} />
      <Route path="/invite/:token" component={InvitePage} />
      <Route path="/join/:code" component={JoinPage} />
      <Route path="/status" component={StatusPage} />
      <Route path="/account/*?" component={AccountArea} />
      <Route path="/start">{() => <Redirect to="/account/types" />}</Route>
      <Route path="/app" component={BuyerArea} />
      <Route path="/app/*?" component={BuyerArea} />
      <Route path="/provider" component={ProviderArea} />
      <Route path="/provider/*?" component={ProviderArea} />
      <Route path="/company" component={CompanyArea} />
      <Route path="/company/*?" component={CompanyArea} />
      <Route path="/supplier" component={SupplierArea} />
      <Route path="/supplier/*?" component={SupplierArea} />
      <Route path="/admin" component={AdminArea} />
      <Route path="/admin/*?" component={AdminArea} />
      <Route component={NotFoundPage} />
      </Switch>
    </AppErrorBoundary>
  );
}
