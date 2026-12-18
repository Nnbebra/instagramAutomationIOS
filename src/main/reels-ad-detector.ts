import { parseXmlNodes } from './dom/fast-xml-index.js';

export interface ReelsAdDetection {
  isAd: boolean;
  markers: string[];
}

/** Explicit sponsorship / ad disclosure labels across EN, ES, RU, PT, DE, FR, IT, TR, PL. */
const sponsoredDisclosureMarkers = [
  'sponsored',
  'paid partnership',
  'promoted',
  'реклама',
  'рекламная публикация',
  'оплачено партнером',
  'оплачено партнёром',
  'publicidad',
  'patrocinado',
  'patrocinada',
  'anuncio',
  'gesponsert',
  'anzeige',
  'sponsorisé',
  'sponsorisée',
  'sponsorizzato',
  'sponsorizzata',
  'sponsorlu',
  'sponsorowane',
] as const;

/** Call-to-action buttons that Instagram renders exclusively on paid Ad reels/posts. */
const adCtaMarkers = [
  // English
  'shop now',
  'learn more',
  'install now',
  'download now',
  'sign up',
  'get offer',
  'book now',
  'order now',
  'watch more',
  'apply now',
  'contact us',
  'get quote',
  'play game',
  'open app',
  'use app',
  'buy now',
  'get app',
  'start free trial',
  'view shop',
  'visit instagram profile',
  'visit website',
  'get directions',
  'subscribe now',
  'claim offer',
  'see menu',
  'send whatsapp message',
  // Spanish / Portuguese
  'más información',
  'mas informacion',
  'comprar ahora',
  'comprar',
  'instalar ahora',
  'instalar',
  'descargar',
  'registrarse',
  'ver más',
  'reservar',
  'solicitar',
  'jugar',
  'abrir app',
  'obtener oferta',
  'visitar perfil',
  'ir al sitio web',
  'saiba mais',
  'comprar agora',
  // Russian
  'подробнее',
  'установить',
  'скачать',
  'купить',
  'в магазин',
  'перейти в магазин',
  'регистрация',
  'подать заявку',
  'забронировать',
  'открыть приложение',
  'получить предложение',
  'узнать больше',
  'перейти на сайт',
  // German / French / Italian
  'mehr dazu',
  'jetzt kaufen',
  'jetzt installieren',
  'en savoir plus',
  'acheter',
  'scopri di più',
  'acquista ora',
] as const;

/** Instagram iOS accessibility IDs unique to sponsored/ad elements. */
const adAccessibilityIdPattern =
  /(?:^|[-_])(?:sponsored[-_]?label|ad[-_]?cta|cta[-_]?button|sundial[-_]?ad|reels[-_]?ad|ig[-_]?ad|ad[-_]?badge|sponsored[-_]?content|sponsored[-_]?header|ad[-_]?disclaimer|why[-_]?am[-_]?i[-_]?seeing[-_]?this[-_]?ad)(?:$|[-_])/iu;

function decodeXml(value: string): string {
  return value
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
    .replaceAll('&#10;', ' ')
    .replaceAll('&#13;', ' ')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function matchesMarker(text: string, marker: string): boolean {
  if (text === marker) return true;
  if (text.startsWith(`${marker} `) || text.startsWith(`${marker}·`) || text.startsWith(`${marker} ·`)) return true;
  if (text.endsWith(` ${marker}`) || text.endsWith(`·${marker}`) || text.endsWith(`· ${marker}`)) return true;
  return text.includes(` ${marker} `) || text.includes(`· ${marker} `) || text.includes(` ${marker} ·`);
}

export function detectReelsAd(source: string): ReelsAdDetection {
  if (!source) {
    return { isAd: false, markers: [] };
  }

  const matchedMarkers = new Set<string>();
  const nodes = parseXmlNodes(source);

  // Restrict to visible elements on the active viewport cell (if present) so off-screen
  // preloaded ad cells above/below the viewport do not false-positive on normal Reels.
  const visibleNodes = nodes.filter(n => n.visible !== false);
  const windowNode = visibleNodes.find(n => n.type === 'XCUIElementTypeWindow' && n.height > 0);
  const viewportHeight = windowNode?.height ?? 896;
  const centerY = (windowNode?.y ?? 0) + viewportHeight / 2;
  const activeCell = visibleNodes.find(
    n => n.name === 'sundial-viewer-video-cell' && n.height > 0 && n.y <= centerY && n.y + n.height > centerY,
  );

  for (const node of visibleNodes) {
    if (
      activeCell
      && node.height > 0
      && (node.centerY < activeCell.y - 10 || node.centerY > activeCell.y + activeCell.height + 10)
    ) {
      continue;
    }
    if (node.height > 0 && (node.y + node.height < 0 || node.y > viewportHeight + 20)) {
      continue;
    }

    // 1. Accessibility ID check (most reliable, language-independent)
    if (node.name && adAccessibilityIdPattern.test(node.name)) {
      matchedMarkers.add(`id:${node.name.toLowerCase()}`);
    }

    const rawCandidates = [node.name, node.label, node.value]
      .filter((v): v is string => Boolean(v))
      .map(v => decodeXml(v).replace(/\s+/gu, ' ').trim().toLowerCase());

    const isButtonOrLink =
      node.type === 'XCUIElementTypeButton'
      || node.type === 'XCUIElementTypeLink'
      || node.type === 'XCUIElementTypeCell';

    for (const text of rawCandidates) {
      if (!text) continue;

      // Exact standalone "Ad" disclosure badge (only short label <= 6 chars)
      if (text === 'ad' || text === 'ad ·' || text === '· ad') {
        matchedMarkers.add('ad');
      }

      // 2. Sponsored disclosure markers (allow up to 90 chars for "Sponsored · Paid partnership" headers)
      if (text.length <= 90) {
        for (const marker of sponsoredDisclosureMarkers) {
          if (matchesMarker(text, marker)) {
            matchedMarkers.add(marker);
          }
        }
      }

      // 3. Ad CTA buttons (strictly <= 40 chars; buttons/links or explicit CTA bar text)
      if (text.length <= 40) {
        for (const marker of adCtaMarkers) {
          if (matchesMarker(text, marker) && (isButtonOrLink || text === marker)) {
            matchedMarkers.add(marker);
          }
        }
      }
    }
  }

  return {
    isAd: matchedMarkers.size > 0,
    markers: Array.from(matchedMarkers),
  };
}
