"use client";

import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { ChevronLeft, ChevronRight, ExternalLink, Images, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fmtAgo, fmtDate, plural } from "@/components/admin/admin-list-bits";
import { AdminEmptyState, AdminLoadError } from "@/components/admin/admin-states";
import { enumLabel } from "@/lib/admin/enum-labels";
import { countryConfig, toCountry } from "@/lib/countries";
import { cn } from "@/lib/utils";
import type { GalleryMember, GalleryTile } from "@/lib/admin/gallery";

type GenderFilter = "ALL" | "FEMALE" | "MALE";
const FILTERS: { value: GenderFilter; label: string }[] = [
  { value: "ALL", label: "All" },
  { value: "FEMALE", label: "Women" },
  { value: "MALE", label: "Men" },
];

/** JSON dates arrive as strings */
type Member = Omit<GalleryMember, "createdAt" | "lastActiveAt"> & { createdAt: string; lastActiveAt: string | null };

export default function AdminGalleryPage() {
  const [gender, setGender] = useState<GenderFilter>("ALL");
  const [tiles, setTiles] = useState<GalleryTile[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  // Drops answers to an older filter that arrive after a newer one
  const seq = useRef(0);

  const load = useCallback(async (nextPage: number, filter: GenderFilter) => {
    const mine = ++seq.current;
    setLoading(true);
    setLoadError("");
    try {
      const qs = new URLSearchParams({ page: String(nextPage) });
      if (filter !== "ALL") qs.set("gender", filter);
      const res = await fetch(`/api/admin/gallery?${qs}`);
      const data = await res.json().catch(() => ({}));
      if (mine !== seq.current) return;
      if (!res.ok) {
        setLoadError(data.error || `Could not load the gallery (${res.status})`);
        return;
      }
      setTiles((prev) => (nextPage === 1 ? data.tiles : [...prev, ...data.tiles]));
      setPage(nextPage);
      setTotal(data.total ?? 0);
      setHasMore(!!data.hasMore);
    } catch {
      if (mine === seq.current) setLoadError("Could not load the gallery. Check your connection and try again.");
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(1, gender);
  }, [load, gender]);

  // Viewer: which tile is open
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-display flex items-center gap-3">
          <Images className="h-7 w-7 text-primary" />
          User Gallery
        </h1>
        <p className="text-muted-foreground mt-1">Every member with a photo (main photo). Click a photo for the member&apos;s details and all their photos.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label="Gender" className="inline-flex rounded-lg border p-1">
          {FILTERS.map((f) => (
            <Button
              key={f.value}
              size="sm"
              variant={gender === f.value ? "default" : "ghost"}
              aria-pressed={gender === f.value}
              onClick={() => {
                setOpenIndex(null);
                setGender(f.value);
              }}
            >
              {f.label}
            </Button>
          ))}
        </div>
        {!loadError && (
          <span className="text-sm text-muted-foreground">{loading && tiles.length === 0 ? "Loading…" : plural(total, "member")}</span>
        )}
      </div>

      {loadError ? (
        <AdminLoadError message={loadError} onRetry={() => load(tiles.length ? page + 1 : 1, gender)} />
      ) : !loading && tiles.length === 0 ? (
        <AdminEmptyState icon={Images} title="No photos yet" hint="No member in this country and filter has uploaded a photo." />
      ) : (
        <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8">
          {tiles.map((t, i) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setOpenIndex(i)}
              className="group relative aspect-square overflow-hidden rounded-md border bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              aria-label={`Open photo ${i + 1}`}
            >
              <Image
                src={t.photoUrl}
                alt=""
                fill
                unoptimized
                sizes="(min-width: 1280px) 12vw, (min-width: 768px) 16vw, 33vw"
                className="object-cover transition-transform group-hover:scale-105"
              />
              {t.photoCount > 1 && (
                <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 text-[11px] font-medium text-white">+{t.photoCount - 1}</span>
              )}
            </button>
          ))}
          {loading &&
            Array.from({ length: tiles.length === 0 ? 24 : 8 }).map((_, i) => (
              <div key={`s${i}`} className="aspect-square animate-pulse rounded-md bg-muted" />
            ))}
        </div>
      )}

      {hasMore && !loadError && (
        <div className="flex justify-center">
          <Button variant="outline" disabled={loading} onClick={() => load(page + 1, gender)}>
            {loading ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : null}
            Load more
          </Button>
        </div>
      )}

      <MemberViewer
        tiles={tiles}
        index={openIndex}
        onIndex={setOpenIndex}
        canLoadMore={hasMore && !loading}
        onLoadMore={() => load(page + 1, gender)}
      />
    </div>
  );
}

function MemberViewer({
  tiles,
  index,
  onIndex,
  canLoadMore,
  onLoadMore,
}: {
  tiles: GalleryTile[];
  index: number | null;
  onIndex: (i: number | null) => void;
  canLoadMore: boolean;
  onLoadMore: () => void;
}) {
  const tile = index !== null ? tiles[index] : null;
  const tileId = tile?.id;
  // What was loaded, for which member: anything for another member counts as "still loading"
  const [loaded, setLoaded] = useState<{ id: string; member?: Member; error?: string } | null>(null);
  const [photoAt, setPhotoAt] = useState<{ id: string; i: number } | null>(null);
  const seq = useRef(0);

  const fetchMember = useCallback(async (id: string) => {
    const mine = ++seq.current;
    try {
      const res = await fetch(`/api/admin/gallery/${id}`);
      const data = await res.json().catch(() => ({}));
      if (mine !== seq.current) return;
      if (!res.ok) setLoaded({ id, error: data.error || `Could not load this member (${res.status})` });
      else setLoaded({ id, member: data.member });
    } catch {
      if (mine === seq.current) setLoaded({ id, error: "Could not load this member. Check your connection and try again." });
    }
  }, []);

  // Effect Event: opening another member starts its load without re-running on every fetchMember identity
  const openMember = useEffectEvent((id: string) => {
    fetchMember(id);
  });
  useEffect(() => {
    if (tileId) openMember(tileId);
  }, [tileId]);

  const current = loaded && loaded.id === tileId ? loaded : null;
  const member = current?.member ?? null;
  const error = current?.error ?? "";
  const photo = photoAt && photoAt.id === tileId ? photoAt.i : 0;
  const photos = member?.photos ?? [];
  const shown = photos[photo]?.url ?? tile?.photoUrl;
  const atLast = index !== null && index >= tiles.length - 1;

  function setPhoto(i: number) {
    if (tileId) setPhotoAt({ id: tileId, i });
  }
  function step(delta: number) {
    if (photos.length > 1) setPhoto((photo + delta + photos.length) % photos.length);
  }
  function memberStep(delta: number) {
    if (index === null) return;
    const next = index + delta;
    if (next >= 0 && next < tiles.length) onIndex(next);
    else if (delta > 0 && canLoadMore) onLoadMore();
  }

  return (
    <Dialog open={!!tile} onOpenChange={(open) => !open && onIndex(null)}>
      <DialogContent
        className="sm:max-w-3xl max-h-[92vh] overflow-y-auto"
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") step(-1);
          if (e.key === "ArrowRight") step(1);
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {member ? <bdi>{`${member.firstName} ${member.lastName}`}</bdi> : "Member"}
            {member && (
              <span className="text-sm font-normal text-muted-foreground">
                {member.gender === "FEMALE" ? "Woman" : "Man"}
                {member.age !== null ? ` · ${member.age}` : ""}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-[1fr_16rem]">
          <div className="space-y-2">
            <div className="relative aspect-[4/5] w-full overflow-hidden rounded-lg border bg-muted">
              {shown && <Image src={shown} alt="" fill unoptimized sizes="(min-width: 768px) 32rem, 100vw" className="object-contain" />}
              {photos.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    aria-label="Previous photo"
                    className="absolute left-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70"
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => step(1)}
                    aria-label="Next photo"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70"
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                  <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/60 px-2 text-xs text-white">
                    {photo + 1} / {photos.length}
                  </span>
                </>
              )}
            </div>
            {photos.length > 1 && (
              <div className="flex gap-1.5 overflow-x-auto pb-1">
                {photos.map((p, i) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPhoto(i)}
                    aria-label={`Photo ${i + 1}`}
                    className={cn("relative h-14 w-14 shrink-0 overflow-hidden rounded border", i === photo && "ring-2 ring-primary")}
                  >
                    <Image src={p.url} alt="" fill unoptimized sizes="56px" className="object-cover" />
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 text-sm">
            {error ? (
              <AdminLoadError
                message={error}
                onRetry={() => {
                  if (!tile) return;
                  setLoaded(null);
                  fetchMember(tile.id);
                }}
              />
            ) : !member ? (
              <div className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  <Badge variant="outline">{enumLabel("userStatus", member.status)}</Badge>
                  {member.isDeactivated && <Badge className="bg-amber-100 text-amber-800">Paused</Badge>}
                  {member.isFlagged && <Badge variant="destructive">Flagged</Badge>}
                  {!member.profileComplete && <Badge variant="outline">Setup unfinished</Badge>}
                </div>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5">
                  <Fact label="Phone" value={member.phone ? <span dir="ltr">+{member.phone}</span> : null} />
                  <Fact label="Country" value={countryConfig(toCountry(member.country)).nameEn} />
                  <Fact label="City" value={member.city} />
                  <Fact label="Nationality" value={member.nationality} />
                  <Fact label="Marital status" value={member.maritalStatus} />
                  <Fact label="Education" value={member.education} />
                  <Fact label="Job" value={member.job} />
                  <Fact label="Religiosity" value={member.religiosity} />
                  <Fact label="Height" value={member.height ? `${member.height} cm` : null} />
                  <Fact label="Joined" value={fmtDate(member.createdAt)} />
                  <Fact label="Last seen" value={member.lastActiveAt ? fmtAgo(member.lastActiveAt) : null} />
                  <Fact label="Photos" value={String(member.photos.length)} />
                </dl>
                <Button asChild className="w-full">
                  <Link href={`/admin/users/${member.id}`}>
                    <ExternalLink className="h-4 w-4 me-2" />
                    Open profile
                  </Link>
                </Button>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 border-t pt-3">
          <Button variant="outline" size="sm" disabled={index === 0} onClick={() => memberStep(-1)}>
            <ChevronLeft className="h-4 w-4 me-1" /> Previous member
          </Button>
          <Button variant="outline" size="sm" disabled={atLast && !canLoadMore} onClick={() => memberStep(1)}>
            {atLast && canLoadMore ? "Load more" : "Next member"} <ChevronRight className="h-4 w-4 ms-1" />
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{typeof value === "string" ? <bdi>{value}</bdi> : value}</dd>
    </>
  );
}
