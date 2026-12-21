import type { Workspace } from "@/lib/me";

/**
 * Short first-visit tours, one per account type. A step points at a place on screen:
 * "nav:<path>" is that item in the side menu (desktop) or the bottom bar (phone); "switcher" and
 * "notifications" are in the top bar. With no anchor, or when the place is not on screen, the step
 * shows in the middle without a highlight.
 */
export type TourStep = { anchor?: string; ar: [string, string]; en: [string, string] };

export const TOURS: Partial<Record<Workspace, TourStep[]>> = {
  buyer: [
    { ar: ["أهلاً بك في labbio", "اكتب ما تحتاجه بكلماتك، فيصل طلبك إلى مزودين موثّقين يرسلون عروضهم، وتقارن بينها وتختار. النشر مجاني."], en: ["Welcome to labbio", "Describe what you need in your own words; verified providers send offers, and you compare and choose. Posting is free."] },
    { anchor: "new-request", ar: ["اطلب خدمة", "من هنا تبدأ طلباً جديداً. يكفي وصف قصير، ونسألك بعدها ما يلزم فقط، والباقي اختياري."], en: ["Request a service", "Start a new request here. A short description is enough; we then ask only what is needed, the rest is optional."] },
    { anchor: "nav:/app/pending", ar: ["بانتظارك", "كل ما يحتاج قرارك في مكان واحد: عروض وصلت، موافقات، ومواعيد تقترب."], en: ["Waiting for you", "Everything that needs your decision in one place: new offers, approvals and close deadlines."] },
    { anchor: "nav:/app/requests", ar: ["طلباتي", "تابع كل طلب وعروضه، وقارنها جنباً إلى جنب قبل أن تختار."], en: ["My requests", "Follow each request and its offers, and compare them side by side before you choose."] },
    { anchor: "switcher", ar: ["حساباتك", "إن كان لك حساب شركة أو مزود أو تاجر، تنتقل بينها من هنا، ولكل حساب طلباته وإشعاراته."], en: ["Your accounts", "If you also have a company, provider or merchant account, switch here; each keeps its own requests and notifications."] },
  ],
  provider: [
    { ar: ["أهلاً بك كمزود خدمة", "تصلك طلبات تطابق تخصصك ومناطقك، فترسل عرضك، ويختار العميل. لا عمولة إلزامية."], en: ["Welcome, provider", "Requests matching your specialties and areas reach you; you send an offer and the client chooses. No mandatory commission."] },
    { anchor: "nav:/provider/verification", ar: ["وثّق حسابك أولاً", "ارفع الرخصة التجارية وهوية المالك. الحساب الموثّق يظهر بشارة التوثيق ويثق به العملاء أكثر."], en: ["Verify your account first", "Upload the trade licence and the owner's ID. A verified account shows the badge and earns more trust."] },
    { anchor: "nav:/provider/opportunities", ar: ["الفرص", "طلبات العملاء المطابقة لك. افتح الطلب واقرأ التفاصيل ثم أرسل عرضك."], en: ["Opportunities", "Client requests that match you. Open one, read the details and send your offer."] },
    { anchor: "nav:/provider/quotes", ar: ["عروضي", "كل عروضك وحالتها: مرسل، في القائمة المختصرة، مقبول."], en: ["My offers", "All your offers and their status: sent, shortlisted, accepted."] },
    { anchor: "nav:/provider/pending", ar: ["بانتظارك", "ما يحتاج ردك: أسئلة العملاء، جولة العرض النهائي، ومواعيد تقترب."], en: ["Waiting for you", "What needs your reply: client questions, final-offer rounds and close deadlines."] },
    { anchor: "switcher", ar: ["حساباتك", "تنتقل من هنا بين حساب المزود وحساباتك الأخرى، دون خلط بينها."], en: ["Your accounts", "Switch here between your provider account and your other accounts, kept apart."] },
  ],
  company: [
    { ar: ["أهلاً بك في حساب الشركة", "اطلبوا الخدمات باسم الشركة، بموافقات وفريق وفروع، وكل شيء في سجل واحد."], en: ["Welcome to the company account", "Request services in the company's name, with approvals, a team and branches, all in one record."] },
    { anchor: "nav:/company/members", ar: ["الفريق", "ادعُ زملاءك وحدد دور كل واحد: مشتريات، مالية، أو موافقة."], en: ["Team", "Invite colleagues and set each one's role: procurement, finance or approver."] },
    { anchor: "nav:/company/approvals", ar: ["الموافقات", "حدد متى يحتاج الطلب موافقة قبل نشره، ومن يوافق عليه."], en: ["Approvals", "Set when a request needs approval before it is published, and who approves it."] },
    { anchor: "nav:/company/requests", ar: ["طلبات الشركة", "كل طلبات الشركة وعروضها في مكان واحد."], en: ["Company requests", "All the company's requests and their offers in one place."] },
    { anchor: "nav:/company/verification", ar: ["توثيق الشركة", "ارفع الرخصة التجارية ليظهر حساب الشركة موثّقاً للمزودين."], en: ["Company verification", "Upload the trade licence so providers see the company as verified."] },
    { anchor: "switcher", ar: ["حساباتك", "تنتقل من هنا بين الشركة وحسابك الشخصي وحساباتك الأخرى."], en: ["Your accounts", "Switch here between the company, your personal account and your other accounts."] },
  ],
  supplier: [
    { ar: ["أهلاً بك كتاجر أو مورّد", "اعرض منتجاتك، واستقبل الطلبات من العملاء ومن المزودين الذين يحتاجون مواد."], en: ["Welcome, merchant", "List your products and receive orders from clients and from providers who need materials."] },
    { anchor: "nav:/supplier/catalog", ar: ["الكتالوج", "أضف منتجاتك بأسعارها ووحداتها."], en: ["Catalogue", "Add your products with prices and units."] },
    { anchor: "nav:/supplier/orders", ar: ["الطلبات", "تابع طلبات الشراء من الاستلام حتى التسليم."], en: ["Orders", "Follow purchase orders from receipt to delivery."] },
    { anchor: "nav:/supplier/opportunities", ar: ["الفرص", "طلبات توريد تطابق ما تبيعه. أرسل عرضك عليها."], en: ["Opportunities", "Supply requests that match what you sell. Send your offer."] },
    { anchor: "nav:/supplier/verification", ar: ["التوثيق", "ارفع الرخصة التجارية ليظهر متجرك موثّقاً."], en: ["Verification", "Upload the trade licence so your store shows as verified."] },
    { anchor: "switcher", ar: ["حساباتك", "تنتقل من هنا بين المتجر وحساباتك الأخرى."], en: ["Your accounts", "Switch here between the store and your other accounts."] },
  ],
};

/** The home page of each account type, where the tour starts on a first visit. */
export const TOUR_HOME: Partial<Record<Workspace, string>> = { buyer: "/app", provider: "/provider", company: "/company", supplier: "/supplier" };

export const tourSeenKey = (userId: number | string, ws: Workspace) => `labbio-tour:${userId}:${ws}`;
export const TOUR_EVENT = "labbio:tour";
