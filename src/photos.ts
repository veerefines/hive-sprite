/**
 * Photos from Wikipedia / Wikimedia Commons: keyless, free, credited.
 *
 * A place only gets a photo when we're confident it shows that place: the
 * Wikipedia article's title matches the place name, or (for landmarks) the
 * article sits within a few dozen metres. Restaurants and cafés rarely have
 * articles, so most of them get none and the UI draws a category card instead
 * of a misleading photo.
 */
import { haversineKm } from './lib/geo.ts'

export interface Photo {
  url: string
  /** The Wikipedia article or Commons page the image comes from (credit link). */
  page: string
  title: string
  /** All available photos for this place (up to 5). */
  gallery?: Array<{ url: string; page: string }>
}

const UA = 'hive-sprite/0.2 (Fly.io Hacksgiving entry; https://github.com/veerefines/hive-sprite)'
const LANDMARK = new Set(['attraction', 'viewpoint', 'museum', 'gallery', 'park', 'market', 'hotel', 'cafe'])

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
}
const STOP = new Set(['de', 'da', 'do', 'das', 'dos', 'the', 'of', 'la', 'le', 'el', 'and', 'e', 'di', 'del', 'des', 'du', 'restaurant', 'cafe'])
function tokens(s: string): string[] {
  return norm(s).split(' ').filter((t) => t.length > 1 && !STOP.has(t))
}

/** Share of the place name's words found in the article title. */
export function nameMatch(place: string, title: string): number {
  const a = tokens(place)
  if (!a.length) return 0
  const b = new Set(tokens(title))
  return a.filter((t) => b.has(t)).length / a.length
}

/** Pick the article that really is this place, or none. */
export function pickPhoto(
  place: { name: string; lat: number; lng: number; kind?: string },
  pages: Array<{ title: string; lat: number; lng: number; thumb?: string }>,
): Photo | null {
  let best: { p: (typeof pages)[number]; score: number } | null = null
  for (const p of pages) {
    if (!p.thumb) continue
    const m = nameMatch(place.name, p.title)
    const km = haversineKm(place, p)
    let score = 0
    if ((m >= 0.8 && km < 1.5) || (m >= 0.6 && km < 0.4)) score = 2 + m
    else if (LANDMARK.has(place.kind ?? '') && km < 0.06 && m >= 0.3) score = 1 + m
    if (score && (!best || score > best.score)) best = { p, score }
  }
  return best ? { url: best.p.thumb!, page: `https://en.wikipedia.org/wiki/${encodeURIComponent(best.p.title.replace(/ /g, '_'))}`, title: best.p.title } : null
}

/** File names that never show a place: documents, scans, maps, diagrams. */
const NOT_A_PHOTO = /\.(pdf|djvu|svg|tif|tiff|ogv|webm|ogg)($|\/)|page\d+-\d+px/i

/** Search Wikimedia Commons for images by place name, keeping only files that name the place. */
export async function commonsSearch(query: string, f: typeof fetch): Promise<Array<{ url: string; page: string; title: string }>> {
  if (!query || query.length < 3) return []
  try {
    const url =
      'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
      `&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=10&gsrnamespace=6` +
      '&prop=imageinfo&iiprop=url|mime|extmetadata&iiurlwidth=800'
    const res = await f(url, { headers: { 'user-agent': UA } })
    if (!res.ok) return []
    const data = (await res.json()) as {
      query?: { pages?: Array<{ title: string; imageinfo?: Array<{ thumburl?: string; descriptionurl?: string; mime?: string; extmetadata?: { ObjectName?: { value: string } } }> }> }
    }
    return (data.query?.pages ?? [])
      .filter((p) => {
        const info = p.imageinfo?.[0]
        if (!info?.thumburl || NOT_A_PHOTO.test(info.thumburl) || NOT_A_PHOTO.test(p.title)) return false
        if (info.mime && !info.mime.startsWith('image/')) return false
        // A search hit that doesn't name the place is a different place's photo.
        return nameMatch(query, p.title.replace(/^File:/, '').replace(/\.[a-z0-9]+$/i, '')) >= 0.6
      })
      .slice(0, 5)
      .map((p) => ({
        url: p.imageinfo![0].thumburl!,
        page: p.imageinfo![0].descriptionurl ?? '',
        title: p.imageinfo![0].extmetadata?.ObjectName?.value ?? p.title.replace(/^File:/, ''),
      }))
  } catch {
    return []
  }
}

/** Generic category photos from Commons as absolute fallback. */
const GENERIC_PHOTOS: Record<string, string[]> = {
  restaurant: ['Indian cuisine', 'Restaurant interior', 'Fine dining'],
  cafe: ['Coffeehouse', 'Café', 'Coffee shop'],
  bakery: ['Bakery', 'Bread shop', 'Pastries'],
  hotel: ['Hotel room', 'Hotel lobby', 'Boutique hotel'],
  museum: ['Museum interior', 'Art museum', 'Exhibition hall'],
  market: ['Food market', 'Street market', 'Local market'],
}

async function genericPhotos(kind: string, f: typeof fetch): Promise<Array<{ url: string; page: string; title: string }>> {
  const queries = GENERIC_PHOTOS[kind] ?? []
  for (const query of queries) {
    try {
      const url =
        'https://commons.wikimedia.org/w/api.php?action=query&format=json&formatversion=2&origin=*' +
        `&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=5&gsrnamespace=6` +
        '&prop=imageinfo&iiprop=url|mime&iiurlwidth=800'
      const res = await f(url, { headers: { 'user-agent': UA } })
      if (!res.ok) continue
      const data = (await res.json()) as { query?: { pages?: Array<{ title: string; imageinfo?: Array<{ thumburl?: string; descriptionurl?: string; mime?: string }> }> } }
      const hit = (data.query?.pages ?? []).find((p) => {
        const info = p.imageinfo?.[0]
        return info?.thumburl && (!info.mime || info.mime.startsWith('image/')) && !NOT_A_PHOTO.test(info.thumburl) && !NOT_A_PHOTO.test(p.title)
      })
      if (hit?.imageinfo?.[0].thumburl) {
        return [{ url: hit.imageinfo[0].thumburl, page: hit.imageinfo[0].descriptionurl ?? '', title: `${query} (typical ${kind})` }]
      }
    } catch {
      /* try the next query */
    }
  }
  return []
}

export async function photoForPlace(
  place: { name: string; lat: number; lng: number; kind?: string },
  f: typeof fetch = fetch,
): Promise<Photo | null> {
  // 1. Try Wikipedia geosearch (expanded to 2km for better coverage)
  const wikiUrl =
    'https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&generator=geosearch' +
    `&ggscoord=${place.lat.toFixed(5)}%7C${place.lng.toFixed(5)}&ggsradius=2000&ggslimit=30` +
    '&prop=pageimages%7Ccoordinates&piprop=thumbnail&pithumbsize=800&pilimit=30&origin=*'
  try {
    const res = await f(wikiUrl, { headers: { 'user-agent': UA } })
    if (res.ok) {
      const data = (await res.json()) as {
        query?: { pages?: Array<{ title: string; coordinates?: Array<{ lat: number; lon: number }>; thumbnail?: { source: string } }> }
      }
      const pages = (data.query?.pages ?? [])
        .filter((p) => p.coordinates?.[0])
        .map((p) => ({ title: p.title, lat: p.coordinates![0].lat, lng: p.coordinates![0].lon, thumb: p.thumbnail?.source }))
      const matched = pickPhoto(place, pages)
      if (matched) {
        // Fetch a few more photos from Commons search to build gallery
        const gallery = await commonsSearch(place.name, f)
        return { ...matched, gallery: gallery.slice(0, 4) }
      }
    }
  } catch {
    /* continue to fallbacks */
  }

  // 2. Try Wikimedia Commons search by place name
  const commons = await commonsSearch(place.name, f)
  if (commons.length) {
    return {
      url: commons[0].url,
      page: commons[0].page,
      title: place.name,
      gallery: commons.slice(1, 5),
    }
  }

  // 3. Generic category photos as last resort
  if (place.kind) {
    const generic = await genericPhotos(place.kind, f)
    if (generic.length) {
      return {
        url: generic[0].url,
        page: generic[0].page,
        title: `${place.kind.charAt(0).toUpperCase() + place.kind.slice(1)} photo`,
        gallery: [],
      }
    }
  }

  return null
}

/** Cover photo for a destination from its Wikipedia summary. */
export async function photoForDestination(name: string, f: typeof fetch = fetch): Promise<Photo | null> {
  const title = name.split(',')[0].trim()
  if (!title) return null
  try {
    const res = await f(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}?redirect=true`, { headers: { 'user-agent': UA } })
    if (!res.ok) return null
    const d = (await res.json()) as { type?: string; title?: string; originalimage?: { source: string; width: number }; thumbnail?: { source: string }; content_urls?: { desktop?: { page?: string } } }
    if (d.type === 'disambiguation') return null
    // Wikimedia only serves standard thumbnail widths (330, 500, 960, 1280, 1920, 3840).
    const width = d.originalimage?.width ?? 0
    const src = width >= 1280 ? d.thumbnail?.source?.replace(/\/\d+px-/, '/1280px-') : (d.originalimage?.source ?? d.thumbnail?.source)
    if (!src) return null
    return { url: src, page: d.content_urls?.desktop?.page ?? '', title: d.title ?? title }
  } catch {
    return null
  }
}

/** Run fn over items with at most `n` in flight. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let i = 0
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++
        out[k] = await fn(items[k])
      }
    }),
  )
  return out
}
