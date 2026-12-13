import type { AppLanguage } from "../types/jarvis.ts";

export interface UiLocaleStrings {
  langName: string;
  listening: string;
  speaking: string;
  thinking: string;
  muted: string;
  messagePlaceholder: string;
  systemMonitor: string;
  recentConv: string;
  noMessages: string;
  handTrackingBtn: string;
  coreBtn: string;
  hologramBtn: string;
  globeBtn: string;
  studio3dBtn: string;
  settingsTitle: string;
  replyHint: string;
}

export const APP_LANGUAGES: Array<{ id: AppLanguage; label: string; native: string }> = [
  { id: "en", label: "English", native: "English" },
  { id: "ary", label: "Moroccan Darija", native: "الدارجة المغربية" },
  { id: "fr", label: "French", native: "Français" },
  { id: "ar", label: "Arabic", native: "العربية" },
  { id: "es", label: "Spanish", native: "Español" },
];

export const SUPPORTED_LANGUAGES: Array<{ id: AppLanguage; label: string; nativeLabel: string }> =
  APP_LANGUAGES.map((l) => ({
    id: l.id,
    label: l.label,
    nativeLabel: `${l.native} (${l.label})`,
  }));

const LOCALES: Record<AppLanguage, UiLocaleStrings> = {
  en: {
    langName: "English",
    listening: "LISTENING",
    speaking: "SPEAKING",
    thinking: "THINKING",
    muted: "MICROPHONE MUTED",
    messagePlaceholder: "Message JARVIS...",
    systemMonitor: "SYSTEM MONITOR",
    recentConv: "Recent conversation",
    noMessages: "No messages yet",
    handTrackingBtn: "HANDS",
    coreBtn: "CORE",
    hologramBtn: "HOLOGRAM",
    globeBtn: "GLOBE",
    studio3dBtn: "3D STUDIO",
    settingsTitle: "JARVIS / SETTINGS",
    replyHint: "Reply in natural English.",
  },
  ary: {
    langName: "Moroccan Darija (الدارجة المغربية)",
    listening: "كايسمع",
    speaking: "كايهضر",
    thinking: "كيفكر",
    muted: "الميكرو ساكت",
    messagePlaceholder: "كتب الميساج لـ JARVIS...",
    systemMonitor: "مراقبة النظام",
    recentConv: "المحادثة الأخيرة",
    noMessages: "مازال ماكاين حتى ميساج",
    handTrackingBtn: "تتبع اليد",
    coreBtn: "النواة",
    hologramBtn: "الهولوغرام",
    globeBtn: "الكرة الأرضية",
    studio3dBtn: "ستوديو 3D",
    settingsTitle: "جارفيس / الإعدادات",
    replyHint: "Jawb b Darija Maghribiya tabi3iya w wadha (Moroccan Darija in Arabic or Latin script matching the user).",
  },
  fr: {
    langName: "Français",
    listening: "À L'ÉCOUTE",
    speaking: "PARLE",
    thinking: "RÉFLEXION",
    muted: "MICRO COUPÉ",
    messagePlaceholder: "Écrire à JARVIS...",
    systemMonitor: "MONITEUR SYSTÈME",
    recentConv: "Conversation récente",
    noMessages: "Aucun message",
    handTrackingBtn: "MAINS",
    coreBtn: "NOYAU",
    hologramBtn: "HOLOGRAMME",
    globeBtn: "GLOBE",
    studio3dBtn: "STUDIO 3D",
    settingsTitle: "JARVIS / PARAMÈTRES",
    replyHint: "Réponds naturellement en français clair et précis.",
  },
  ar: {
    langName: "العربية",
    listening: "يستمع",
    speaking: "يتحدث",
    thinking: "يفكر",
    muted: "الميكروفون مكتوم",
    messagePlaceholder: "أرسل رسالة إلى جارفيس...",
    systemMonitor: "مراقب النظام",
    recentConv: "المحادثة الأخيرة",
    noMessages: "لا توجد رسائل بعد",
    handTrackingBtn: "تتبع اليد",
    coreBtn: "النواة",
    hologramBtn: "الهولوغرام",
    globeBtn: "الكرة الأرضية",
    studio3dBtn: "استوديو ثلاثي الأبعاد",
    settingsTitle: "جارفيس / الإعدادات",
    replyHint: "أجب باللغة العربية الفصحى الواضحة والدقيقة.",
  },
  es: {
    langName: "Español",
    listening: "ESCUCHANDO",
    speaking: "HABLANDO",
    thinking: "PENSANDO",
    muted: "MICRÓFONO SILENCIADO",
    messagePlaceholder: "Escribe a JARVIS...",
    systemMonitor: "MONITOR DE SISTEMA",
    recentConv: "Conversación reciente",
    noMessages: "Sin mensajes aún",
    handTrackingBtn: "MANOS",
    coreBtn: "NÚCLEO",
    hologramBtn: "HOLOGRAMA",
    globeBtn: "GLOBO",
    studio3dBtn: "ESTUDIO 3D",
    settingsTitle: "JARVIS / AJUSTES",
    replyHint: "Responde de forma natural y precisa en español.",
  },
};

export function getUiLocale(lang?: AppLanguage): UiLocaleStrings {
  return LOCALES[lang || "en"] || LOCALES.en;
}

const OFFLINE_PHRASE_TRANSLATIONS: Array<{
  en: string;
  ary: string;
  fr: string;
  ar: string;
  es: string;
}> = [
  {
    en: "Hello, how are you?",
    ary: "السلام، كيف داير؟ كلشي بخير؟",
    fr: "Bonjour, comment allez-vous ?",
    ar: "مرحباً، كيف حالك؟",
    es: "Hola, ¿cómo estás?",
  },
  {
    en: "All systems are operational.",
    ary: "الأنظمة كلها خدامة مزيان دابا.",
    fr: "Tous les systèmes sont opérationnels.",
    ar: "جميع الأنظمة تعمل بكفاءة الآن.",
    es: "Todos los sistemas están operativos.",
  },
  {
    en: "Switch to hand tracking mode.",
    ary: "حول لوضع تتبع اليد دابا.",
    fr: "Passez en mode suivi des mains.",
    ar: "انتقل إلى وضع تتبع اليد.",
    es: "Cambia al modo de seguimiento de manos.",
  },
  {
    en: "Open the 3D hologram.",
    ary: "حل الهولوغرام ثلاثي الأبعاد.",
    fr: "Ouvrez l'hologramme 3D.",
    ar: "افتح الهولوغرام ثلاثي الأبعاد.",
    es: "Abre el holograma 3D.",
  },
];

export function offlineTranslateFallback(text: string, target: AppLanguage): string {
  const clean = text.trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  const match = OFFLINE_PHRASE_TRANSLATIONS.find((row) =>
    Object.values(row).some((v) => v.toLowerCase() === lower)
  );
  if (match) return match[target];
  const label = getUiLocale(target).langName;
  return `[${label} offline glossary] ${clean}`;
}
