// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Inherited material remains Apache-2.0; Ork thread-lock budget coverage is PolyForm-covered.

import type { ConnectorRegistry } from "@orkbot/adapters";
import {
  ConnectorUnavailableError,
  legacyConnectorId,
  resolveConfiguredConnector,
} from "@orkbot/adapters";
import type { Actor, MessageBlock } from "@orkbot/contracts";
import {
  appConnectCard,
  connectedAppBlocks,
  matchAppCatalog,
  matchesAppConnection,
  matchUiLocale,
} from "@orkbot/core";
import type { Prisma, PrismaClient, ThreadEvents } from "@orkbot/db";
import {
  appendEventInTransaction,
  createThreadMessageInTransaction,
  IsolationError,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@orkbot/db";
import { requireBotThread } from "#modules/threads/bot-thread";
import { resolveThreadTarget } from "#modules/threads/thread-target";

/**
 * First-run conversational onboarding, seeded deterministically into the bot's
 * thread: greeting, a focus choice, and available app cards the user authorizes
 * inline. Focus must not rename the bot. No model tokens are spent.
 */

type OnboardingDeps = {
  prisma: PrismaClient;
  events: ThreadEvents;
  connectors: ConnectorRegistry;
};

type FocusOption = {
  id: string;
  letter: string;
  label: string;
  summary: string;
  apps: string[];
};

const FOCUS_OPTIONS: FocusOption[] = [
  {
    id: "day",
    letter: "A",
    label: "Day-to-day work",
    summary: "Slack, calendar, and email",
    apps: ["slack", "gmail", "googlecalendar"],
  },
  {
    id: "inbox",
    letter: "B",
    label: "Inbox & email",
    summary: "email and calendar",
    apps: ["gmail", "googlecalendar", "slack"],
  },
  {
    id: "research",
    letter: "C",
    label: "Research & writing",
    summary: "the web, notes, and docs",
    apps: ["hackernews", "notion", "googledocs"],
  },
  {
    id: "everything",
    letter: "D",
    label: "A bit of everything",
    summary: "Slack, calendar, and email",
    apps: ["slack", "gmail", "googlecalendar"],
  },
];

type FocusId = "day" | "inbox" | "research" | "everything";

type FocusLocaleCopy = {
  question: string;
  options: Record<FocusId, { label: string; summary: string }>;
  acknowledged: (summary: string) => string;
  noCards: string;
  joinList: (items: string[]) => string;
  connectPrompt: (named: string) => string;
  connectFollowUp: (count: number) => string;
};

const ONBOARDING_LOCALES = [
  "en",
  "pl",
  "de",
  "es",
  "fr",
  "pt-BR",
  "ja",
  "ko",
  "zh-CN",
  "zh-TW",
  "ru",
  "tr",
  "nl",
  "he",
  "hi",
] as const;

type OnboardingLocale = (typeof ONBOARDING_LOCALES)[number];

const ENGLISH_COPY: FocusLocaleCopy = {
  question: "What do you want me on first?",
  options: {
    day: { label: "Day-to-day work", summary: "Slack, calendar, and email" },
    inbox: { label: "Inbox & email", summary: "email and calendar" },
    research: { label: "Research & writing", summary: "the web, notes, and docs" },
    everything: { label: "A bit of everything", summary: "Slack, calendar, and email" },
  },
  acknowledged: (summary) =>
    `Got it. ${capitalize(summary)}. I’ll see what’s already connected so I don’t make you set something up twice.`,
  noCards: "What would you like to work on first?",
  joinList: (items) =>
    `${items.slice(0, -1).join(", ")}${items.length > 1 ? ", and " : ""}${items.at(-1) ?? ""}`,
  connectPrompt: (named) =>
    `${named} are a good place to start. Connect them here and I’ll use what you already have.`,
  connectFollowUp: (count) =>
    `Hit those ${count === 1 ? "one" : count === 2 ? "two" : "three"} and I’ll start pulling the picture.`,
};

function simpleAndJoin(conjunction: string) {
  return (items: string[]) =>
    `${items.slice(0, -1).join(", ")}${items.length > 1 ? ` ${conjunction} ` : ""}${items.at(-1) ?? ""}`;
}

function listJoin(sep: string) {
  return (items: string[]) => items.join(sep);
}

const FOCUS_COPY_BY_LOCALE: Record<OnboardingLocale, FocusLocaleCopy> = {
  en: ENGLISH_COPY,
  pl: {
    question: "Czym mam się zająć na początek?",
    options: {
      day: { label: "Codzienna praca", summary: "Slack, kalendarz i e-mail" },
      inbox: { label: "Skrzynka i e-mail", summary: "e-mail i kalendarz" },
      research: { label: "Research i pisanie", summary: "sieć, notatki i dokumenty" },
      everything: { label: "Trochę wszystkiego", summary: "Slack, kalendarz i e-mail" },
    },
    acknowledged: (summary) =>
      `Jasne — ${summary}. Sprawdzę, co jest już połączone, żeby nie konfigurować niczego dwa razy.`,
    noCards: "Od czego chcesz zacząć?",
    joinList: simpleAndJoin("i"),
    connectPrompt: (named) =>
      `${named} to dobry punkt startowy. Połącz je tutaj, a użyję tego, co już masz.`,
    connectFollowUp: (count) =>
      `Połącz ${count === 1 ? "tę aplikację" : count === 2 ? "te dwie" : "te trzy"}, a zacznę zbierać cały kontekst.`,
  },
  de: {
    question: "Womit soll ich zuerst anfangen?",
    options: {
      day: { label: "Alltagsarbeit", summary: "Slack, Kalender und E-Mail" },
      inbox: { label: "Posteingang & E-Mail", summary: "E-Mail und Kalender" },
      research: { label: "Recherche & Schreiben", summary: "Web, Notizen und Dokumente" },
      everything: { label: "Von allem ein bisschen", summary: "Slack, Kalender und E-Mail" },
    },
    acknowledged: (summary) =>
      `Verstanden — ${summary}. Ich prüfe, was schon verbunden ist, damit du nichts doppelt einrichten musst.`,
    noCards: "Womit möchtest du zuerst starten?",
    joinList: simpleAndJoin("und"),
    connectPrompt: (named) =>
      `${named} sind ein guter Einstieg. Verbinde sie hier, dann nutze ich, was du bereits hast.`,
    connectFollowUp: (count) =>
      `Verbinde ${count === 1 ? "diese eine" : count === 2 ? "diese zwei" : "diese drei"}, dann verschaffe ich mir direkt den Überblick.`,
  },
  es: {
    question: "¿En qué quieres que empiece primero?",
    options: {
      day: { label: "Trabajo diario", summary: "Slack, calendario y correo" },
      inbox: { label: "Bandeja y correo", summary: "correo y calendario" },
      research: { label: "Investigación y redacción", summary: "la web, notas y documentos" },
      everything: { label: "Un poco de todo", summary: "Slack, calendario y correo" },
    },
    acknowledged: (summary) =>
      `Entendido: ${summary}. Veré qué ya está conectado para no hacerte configurarlo dos veces.`,
    noCards: "¿Con qué te gustaría empezar primero?",
    joinList: simpleAndJoin("y"),
    connectPrompt: (named) =>
      `${named} son un buen punto de partida. Conéctalos aquí y usaré lo que ya tienes.`,
    connectFollowUp: (count) =>
      `Conecta ${count === 1 ? "esta" : count === 2 ? "estas dos" : "estas tres"} y empezaré a reunir el contexto.`,
  },
  fr: {
    question: "Par quoi voulez-vous que je commence ?",
    options: {
      day: { label: "Travail quotidien", summary: "Slack, agenda et e-mail" },
      inbox: { label: "Boîte de réception et e-mail", summary: "e-mail et agenda" },
      research: { label: "Recherche et rédaction", summary: "le web, notes et documents" },
      everything: { label: "Un peu de tout", summary: "Slack, agenda et e-mail" },
    },
    acknowledged: (summary) =>
      `Compris — ${summary}. Je vérifie ce qui est déjà connecté pour ne rien vous faire configurer deux fois.`,
    noCards: "Par quoi souhaitez-vous commencer ?",
    joinList: simpleAndJoin("et"),
    connectPrompt: (named) =>
      `${named} sont un bon point de départ. Connectez-les ici et j’utiliserai ce que vous avez déjà.`,
    connectFollowUp: (count) =>
      `Connectez ${count === 1 ? "celle-ci" : count === 2 ? "ces deux-là" : "ces trois-là"} et je rassemblerai le contexte.`,
  },
  "pt-BR": {
    question: "No que você quer que eu comece primeiro?",
    options: {
      day: { label: "Trabalho do dia a dia", summary: "Slack, agenda e e-mail" },
      inbox: { label: "Caixa de entrada e e-mail", summary: "e-mail e agenda" },
      research: { label: "Pesquisa e escrita", summary: "web, notas e documentos" },
      everything: { label: "Um pouco de tudo", summary: "Slack, agenda e e-mail" },
    },
    acknowledged: (summary) =>
      `Entendido — ${summary}. Vou verificar o que já está conectado para você não configurar nada duas vezes.`,
    noCards: "Com o que você gostaria de começar primeiro?",
    joinList: simpleAndJoin("e"),
    connectPrompt: (named) =>
      `${named} são um bom começo. Conecte aqui e eu uso o que você já tem.`,
    connectFollowUp: (count) =>
      `Conecte ${count === 1 ? "este" : count === 2 ? "estes dois" : "estes três"} e eu já começo a juntar o contexto.`,
  },
  ja: {
    question: "まず何からお手伝いしましょうか？",
    options: {
      day: { label: "日々の業務", summary: "Slack、カレンダー、メール" },
      inbox: { label: "受信トレイとメール", summary: "メールとカレンダー" },
      research: { label: "リサーチと執筆", summary: "Web、メモ、ドキュメント" },
      everything: { label: "少しずつ全部", summary: "Slack、カレンダー、メール" },
    },
    acknowledged: (summary) =>
      `了解しました。${summary}ですね。二重設定にならないよう、すでに連携済みのサービスを確認します。`,
    noCards: "最初に何から取りかかりましょうか？",
    joinList: listJoin("、"),
    connectPrompt: (named) =>
      `まずは ${named} から始めるのがおすすめです。ここで連携すれば、既存のデータを使ってすぐ進められます。`,
    connectFollowUp: (count) =>
      `この${count === 1 ? "1つ" : count === 2 ? "2つ" : "3つ"}を連携していただければ、すぐに状況をまとめます。`,
  },
  ko: {
    question: "먼저 어떤 일을 도와드릴까요?",
    options: {
      day: { label: "일상 업무", summary: "Slack, 캘린더, 이메일" },
      inbox: { label: "받은편지함 및 이메일", summary: "이메일과 캘린더" },
      research: { label: "리서치 및 글쓰기", summary: "웹, 메모, 문서" },
      everything: { label: "조금씩 전부", summary: "Slack, 캘린더, 이메일" },
    },
    acknowledged: (summary) =>
      `알겠습니다 — ${summary}. 중복 설정하지 않도록 이미 연결된 항목을 먼저 확인해 볼게요.`,
    noCards: "가장 먼저 어떤 작업부터 시작할까요?",
    joinList: listJoin(", "),
    connectPrompt: (named) =>
      `${named}부터 시작하는 것이 좋습니다. 여기에서 연결해 주시면 기존 데이터를 바로 활용할게요.`,
    connectFollowUp: (count) =>
      `이 ${count === 1 ? "하나" : count === 2 ? "두 가지" : "세 가지"}를 연결해 주시면 전체 맥락을 모아보겠습니다.`,
  },
  "zh-CN": {
    question: "你希望我先帮你处理什么？",
    options: {
      day: { label: "日常工作", summary: "Slack、日历和邮件" },
      inbox: { label: "收件箱与邮件", summary: "邮件和日历" },
      research: { label: "研究与写作", summary: "网页、笔记和文档" },
      everything: { label: "各方面都来一点", summary: "Slack、日历和邮件" },
    },
    acknowledged: (summary) => `好的——${summary}。我会先检查哪些已经连接，避免让你重复配置。`,
    noCards: "你最想先从哪件事开始？",
    joinList: listJoin("、"),
    connectPrompt: (named) => `${named} 是不错的起点。在这里连接后，我会直接使用你现有的内容。`,
    connectFollowUp: (count) =>
      `连接这${count === 1 ? "一个" : count === 2 ? "两个" : "三个"}应用，我就会开始整理完整信息。`,
  },
  "zh-TW": {
    question: "你希望我先幫你處理什麼？",
    options: {
      day: { label: "日常工作", summary: "Slack、行事曆與電子郵件" },
      inbox: { label: "收件匣與電子郵件", summary: "電子郵件與行事曆" },
      research: { label: "研究與寫作", summary: "網頁、筆記與文件" },
      everything: { label: "各來一點", summary: "Slack、行事曆與電子郵件" },
    },
    acknowledged: (summary) => `好的——${summary}。我會先查看哪些已經連線，避免讓你重複設定。`,
    noCards: "你最想先從哪件事開始？",
    joinList: listJoin("、"),
    connectPrompt: (named) => `${named} 是很好的起點。在這裡連線後，我會直接使用你現有的內容。`,
    connectFollowUp: (count) =>
      `連線這${count === 1 ? "一個" : count === 2 ? "兩個" : "三個"}應用程式後，我就會開始彙整情況。`,
  },
  ru: {
    question: "С чего мне начать в первую очередь?",
    options: {
      day: { label: "Повседневная работа", summary: "Slack, календарь и почта" },
      inbox: { label: "Входящие и почта", summary: "почта и календарь" },
      research: { label: "Поиск и тексты", summary: "веб, заметки и документы" },
      everything: { label: "Всего понемногу", summary: "Slack, календарь и почта" },
    },
    acknowledged: (summary) =>
      `Понял — ${summary}. Проверю, что уже подключено, чтобы не настраивать одно и то же дважды.`,
    noCards: "С чего вы хотели бы начать?",
    joinList: simpleAndJoin("и"),
    connectPrompt: (named) =>
      `${named} — отличная отправная точка. Подключите их здесь, и я использую всё, что у вас уже есть.`,
    connectFollowUp: (count) =>
      `Подключите ${count === 1 ? "этот сервис" : count === 2 ? "эти два" : "эти три"}, и я начну собирать общую картину.`,
  },
  tr: {
    question: "İlk olarak neyle ilgilenmemi istersiniz?",
    options: {
      day: { label: "Günlük işler", summary: "Slack, takvim ve e-posta" },
      inbox: { label: "Gelen kutusu ve e-posta", summary: "e-posta ve takvim" },
      research: { label: "Araştırma ve yazma", summary: "web, notlar ve belgeler" },
      everything: { label: "Her şeyden biraz", summary: "Slack, takvim ve e-posta" },
    },
    acknowledged: (summary) =>
      `Anlaşıldı — ${summary}. Aynı şeyi iki kez kurmamanız için nelerin zaten bağlı olduğunu kontrol edeceğim.`,
    noCards: "İlk olarak ne üzerinde çalışmak istersiniz?",
    joinList: simpleAndJoin("ve"),
    connectPrompt: (named) =>
      `${named} başlamak için iyi bir nokta. Bunları buradan bağlayın, mevcut verilerinizi kullanayım.`,
    connectFollowUp: (count) =>
      `Bu ${count === 1 ? "uygulamayı" : count === 2 ? "iki uygulamayı" : "üç uygulamayı"} bağlayın, hemen resmi bir araya getirmeye başlayayım.`,
  },
  nl: {
    question: "Waar zal ik als eerste aan beginnen?",
    options: {
      day: { label: "Dagelijks werk", summary: "Slack, agenda en e-mail" },
      inbox: { label: "Inbox en e-mail", summary: "e-mail en agenda" },
      research: { label: "Onderzoek en schrijven", summary: "het web, notities en documenten" },
      everything: { label: "Van alles wat", summary: "Slack, agenda en e-mail" },
    },
    acknowledged: (summary) =>
      `Begrepen — ${summary}. Ik kijk wat er al gekoppeld is zodat je niets dubbel hoeft in te stellen.`,
    noCards: "Waar wil je als eerste aan werken?",
    joinList: simpleAndJoin("en"),
    connectPrompt: (named) =>
      `${named} zijn een goed begin. Koppel ze hier, dan gebruik ik wat je al hebt.`,
    connectFollowUp: (count) =>
      `Koppel ${count === 1 ? "deze" : count === 2 ? "deze twee" : "deze drie"}, dan breng ik direct alles in kaart.`,
  },
  he: {
    question: "במה תרצו שאתחיל קודם?",
    options: {
      day: { label: "עבודה יומיומית", summary: "Slack, יומן ואימייל" },
      inbox: { label: "תיבת דואר נכנס ואימייל", summary: "אימייל ויומן" },
      research: { label: "מחקר וכתיבה", summary: "אינטרנט, פתקים ומסמכים" },
      everything: { label: "קצת מהכול", summary: "Slack, יומן ואימייל" },
    },
    acknowledged: (summary) =>
      `הבנתי — ${summary}. אבדוק מה כבר מחובר כדי שלא תצטרכו להגדיר שום דבר פעמיים.`,
    noCards: "במה תרצו להתחיל לעבוד קודם?",
    joinList: simpleAndJoin("ו"),
    connectPrompt: (named) => `${named} הם נקודת התחלה טובה. חברו אותם כאן ואשתמש במה שכבר יש לכם.`,
    connectFollowUp: (count) =>
      `חברו את ${count === 1 ? "זה" : count === 2 ? "השניים האלה" : "השלושה האלה"} ואתחיל לאסוף את התמונה המלאה.`,
  },
  hi: {
    question: "आप चाहते हैं कि मैं सबसे पहले किस पर काम करूँ?",
    options: {
      day: { label: "रोज़मर्रा का काम", summary: "Slack, कैलेंडर और ईमेल" },
      inbox: { label: "इनबॉक्स और ईमेल", summary: "ईमेल और कैलेंडर" },
      research: { label: "रिसर्च और लेखन", summary: "वेब, नोट्स और दस्तावेज़" },
      everything: { label: "थोड़ा-थोड़ा सब कुछ", summary: "Slack, कैलेंडर और ईमेल" },
    },
    acknowledged: (summary) =>
      `समझ गया — ${summary}। मैं देख लेता हूँ कि क्या पहले से कनेक्ट है ताकि आपको कुछ भी दो बार सेट न करना पड़े।`,
    noCards: "आप सबसे पहले किस चीज़ पर काम शुरू करना चाहेंगे?",
    joinList: simpleAndJoin("और"),
    connectPrompt: (named) =>
      `${named} शुरुआत करने के लिए अच्छी जगह हैं। इन्हें यहाँ कनेक्ट करें और मैं आपके मौजूदा डेटा का उपयोग करूँगा।`,
    connectFollowUp: (count) =>
      `इन ${count === 1 ? "एक" : count === 2 ? "दो" : "तीन"} को कनेक्ट करें और मैं पूरी जानकारी जुटाना शुरू करूँगा।`,
  },
};

async function focusCopyForUser(prisma: PrismaClient, userId: string): Promise<FocusLocaleCopy> {
  const user = await prisma.user
    ?.findUnique?.({ where: { id: userId }, select: { locale: true } })
    .catch(() => null);
  const locale = matchUiLocale(user?.locale, ONBOARDING_LOCALES);
  return FOCUS_COPY_BY_LOCALE[locale];
}

async function post(
  deps: OnboardingDeps,
  target: { spaceId: string; botId: string; threadId: string },
  blocks: MessageBlock[],
  markUnread = true,
): Promise<string> {
  const committed = await deps.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const message = await createThreadMessageInTransaction(tx, {
      threadId: target.threadId,
      role: "bot",
      markUnread,
      blocks,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks },
    });
    return { message, event };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  await deps.events.notify(target.threadId, committed.event.seq);
  return committed.message.id;
}

/** Sentinel answerId for a focus card the user dismissed without choosing. */
export const FOCUS_DISMISSED_ANSWER_ID = "_dismissed";

export async function startOnboarding(
  deps: OnboardingDeps,
  actor: Actor,
  botId: string,
): Promise<void> {
  const { thread } = await requireBotThread(deps, actor, botId);
  const existing = await deps.prisma.message.count({ where: { threadId: thread.id } });
  if (existing > 0) return;
  // The focus card is posted later via promptFocus so non-first bots can wait ~10s for
  // free typing, or skip if the user already engaged.
}

/** A focus card, or a question the bot asked itself; either way the thread already asks. */
function messageHasChoiceOrAsk(blocks: MessageBlock[]): boolean {
  return blocks.some((block) => block.kind === "choice" || block.kind === "ask");
}

function messageHasPendingChoice(blocks: MessageBlock[]): boolean {
  return blocks.some((block) => block.kind === "choice" && !block.answerId);
}

export async function promptFocus(
  deps: OnboardingDeps,
  actor: Actor,
  botId: string,
): Promise<void> {
  const { bot, thread } = await requireBotThread(deps, actor, botId);
  const target = { spaceId: actor.spaceId, botId: bot.id, threadId: thread.id };
  const copy = await focusCopyForUser(deps.prisma, actor.userId);
  const blocks: MessageBlock[] = [
    {
      kind: "choice",
      question: copy.question,
      options: FOCUS_OPTIONS.map(({ id, letter, label }) => ({
        id,
        letter,
        label: copy.options[id as FocusId]?.label ?? label,
      })),
    },
  ];
  // Check + insert + event in one transaction so concurrent promptFocus calls
  // cannot duplicate cards, and a concurrent user send cannot publish first.
  const committed = await deps.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
    const recent = await tx.message.findMany({
      where: { threadId: thread.id },
      select: { role: true, blocks: true },
      orderBy: { createdAt: "asc" },
    });
    if (recent.some((message) => message.role === "user")) return null;
    if (recent.some((message) => messageHasChoiceOrAsk(message.blocks as MessageBlock[])))
      return null;
    // A bot whose creation intro is running asks what it is for itself (see enqueueBotIntroRun).
    const intro = await tx.run.findFirst({
      where: {
        threadId: thread.id,
        trigger: "created",
        status: { notIn: ["failed", "cancelled"] },
      },
      select: { id: true },
    });
    if (intro) return null;
    const message = await createThreadMessageInTransaction(tx, {
      threadId: target.threadId,
      role: "bot",
      markUnread: false,
      blocks,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks },
    });
    return { message, event };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!committed) return;
  await deps.events.notify(target.threadId, committed.event.seq);
}

export async function dismissFocus(
  deps: OnboardingDeps,
  actor: Actor,
  botId: string,
): Promise<void> {
  const { bot, thread } = await requireBotThread(deps, actor, botId);
  const target = { spaceId: actor.spaceId, botId: bot.id, threadId: thread.id };
  const claimed = await deps.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
    const recent = await tx.message.findMany({
      where: { threadId: thread.id },
      orderBy: { createdAt: "asc" },
    });
    const pending = recent.find((message) =>
      messageHasPendingChoice(message.blocks as MessageBlock[]),
    );
    if (!pending) return null;
    const blocks = (pending.blocks as MessageBlock[]).map((block) =>
      block.kind === "choice" && !block.answerId
        ? { ...block, answerId: FOCUS_DISMISSED_ANSWER_ID }
        : block,
    );
    await tx.message.update({ where: { id: pending.id }, data: { blocks } });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      type: "thread.message.updated",
      payload: { messageId: pending.id, role: "bot", blocks },
    });
    return { messageId: pending.id, blocks, event };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!claimed) return;
  await deps.events.notify(target.threadId, claimed.event.seq);
}

export async function chooseFocus(
  deps: OnboardingDeps,
  actor: Actor,
  botId: string,
  optionId: string,
): Promise<void> {
  const option = FOCUS_OPTIONS.find((entry) => entry.id === optionId);
  if (!option) throw new IsolationError();
  const { bot, thread } = await requireBotThread(deps, actor, botId);
  const target = { spaceId: actor.spaceId, botId: bot.id, threadId: thread.id };

  const claimed = await deps.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
    const recent = await tx.message.findMany({
      where: { threadId: thread.id },
      orderBy: { createdAt: "asc" },
    });
    const pending = recent.find((message) =>
      messageHasPendingChoice(message.blocks as MessageBlock[]),
    );
    if (!pending) return null;
    const blocks = (pending.blocks as MessageBlock[]).map((block) =>
      block.kind === "choice" ? { ...block, answerId: option.id } : block,
    );
    await tx.message.update({ where: { id: pending.id }, data: { blocks } });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      type: "thread.message.updated",
      payload: { messageId: pending.id, role: "bot", blocks },
    });
    return { messageId: pending.id, blocks, event };
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  if (!claimed) return;
  await deps.events.notify(target.threadId, claimed.event.seq);
  const copy = await focusCopyForUser(deps.prisma, actor.userId);

  // Keep the name and title the user chose when creating the bot; the focus
  // step only suggests apps, it must not rename the bot.
  const summary = copy.options[option.id as FocusId]?.summary ?? option.summary;
  await post(
    deps,
    target,
    [
      {
        kind: "text",
        text: copy.acknowledged(summary),
      },
    ],
    false,
  );

  const providers = deps.connectors.managedProviders();
  const catalog = (
    await Promise.all(
      providers.map((provider) =>
        provider
          .catalog({
            operationId: "onboarding.choose",
            traceId: "onboarding.choose",
            spaceId: actor.spaceId,
            userId: actor.userId,
            botId: bot.id,
            signal: AbortSignal.timeout(15_000),
          })
          .catch(() => []),
      ),
    )
  ).flat();
  const cards: MessageBlock[] = option.apps.flatMap((slug) => {
    const entry = matchAppCatalog(catalog, slug);
    return entry ? [appConnectCard(entry)] : [];
  });
  if (!cards.length) {
    await post(deps, target, [
      {
        kind: "text",
        text: copy.noCards,
      },
    ]);
    return;
  }
  const cardNames = cards
    .map((card) => (card.kind === "app_connect" ? card.name : ""))
    .filter(Boolean);
  const named = copy.joinList(cardNames);
  await post(deps, target, [
    {
      kind: "text",
      text: copy.connectPrompt(named),
    },
  ]);
  await post(deps, target, cards);
  await post(deps, target, [
    {
      kind: "text",
      text: copy.connectFollowUp(cards.length),
    },
  ]);
}

export async function markAppConnected(
  deps: OnboardingDeps,
  actor: Actor,
  botId: string,
  provider: string,
  connectorId?: string,
  threadId?: string,
  messageId?: string,
): Promise<void> {
  const { bot, thread: ownThread } = await requireBotThread(deps, actor, botId);
  let thread = ownThread;
  if (threadId && threadId !== ownThread.id) {
    const candidate = await deps.prisma.thread.findFirst({
      where: { id: threadId, spaceId: actor.spaceId },
    });
    if (!candidate?.groupId) throw new IsolationError();
    const target = await resolveThreadTarget(deps.prisma, actor, { groupId: candidate.groupId });
    if (target.kind !== "group" || !target.memberBotIds.includes(botId)) throw new IsolationError();
    thread = { ...ownThread, id: target.threadId };
  }
  const resolvedConnectorId = connectorId ?? legacyConnectorId();
  const providerAdapter = await resolveConfiguredConnector(deps.connectors, resolvedConnectorId);
  if (!providerAdapter) throw new ConnectorUnavailableError();
  const catalog = await providerAdapter.catalog(
    {
      operationId: "onboarding.appConnected",
      traceId: "onboarding.appConnected",
      spaceId: actor.spaceId,
      userId: actor.userId,
      botId,
      signal: AbortSignal.timeout(15_000),
    },
    provider,
  );
  const entry = matchAppCatalog(
    catalog.filter((item) => item.connectorId === resolvedConnectorId),
    provider,
  );
  if (!entry?.connected) return;
  const target = { spaceId: actor.spaceId, botId: bot.id, threadId: thread.id };
  const updates = await deps.prisma.$transaction(async (tx) => {
    // Two authorizations may finish together on an onboarding message with multiple cards.
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
    // Onboarding cards sit at the start of the chat and inline cards near the end;
    // bound both reads so a long chat is never scanned in full.
    const select = { id: true, blocks: true } as const;
    const first = await tx.message.findMany({
      where: { threadId: thread.id },
      select,
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    const latest = await tx.message.findMany({
      where: { threadId: thread.id },
      select,
      orderBy: { createdAt: "desc" },
      take: 200,
    });
    const own = messageId
      ? await tx.message.findMany({ where: { id: messageId, threadId: thread.id }, select })
      : [];
    const messages = [...new Map([...first, ...latest, ...own].map((m) => [m.id, m])).values()];
    const events = [];
    for (const message of messages) {
      const blocks = message.blocks as MessageBlock[];
      if (
        !blocks.some(
          (block) =>
            matchesAppConnection(block, resolvedConnectorId, entry.slug, legacyConnectorId()) &&
            block.status !== "connected",
        )
      )
        continue;
      const next = connectedAppBlocks(blocks, resolvedConnectorId, entry.slug, legacyConnectorId());
      await tx.message.update({ where: { id: message.id }, data: { blocks: next } });
      events.push(
        await appendEventInTransaction(tx, {
          ...target,
          type: "thread.message.updated",
          payload: { messageId: message.id, role: "bot", blocks: next },
        }),
      );
    }
    return events;
  }, THREAD_LOCK_TRANSACTION_OPTIONS);
  for (const event of updates) await deps.events.notify(thread.id, event.seq);
}

function capitalize(value: string): string {
  return value.length > 0 ? (value[0] ?? "").toUpperCase() + value.slice(1) : value;
}
