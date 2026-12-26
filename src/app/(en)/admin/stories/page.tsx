"use client";

import { useCallback, useEffect, useState } from "react";
import { Copy, Download, Loader2, Trophy } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Pager, PersonLink, fmtDateTime, plural, type PersonRef } from "@/components/admin/admin-list-bits";
import { LoadError } from "@/components/admin/inbox-focus";
import { localPhone } from "@/lib/phone";
import { STORY_PATH, STORY_PUBLISH, STORY_STAGES, type StoryPublish, type StoryStage } from "@/lib/success-story";

const EXPORT_URL = "/api/admin/stories/export";

interface Story {
  id: string;
  name: string;
  phone: string;
  country: string;
  stage: StoryStage;
  story: string;
  publish: StoryPublish;
  createdAt: string;
  inDraw: boolean;
  member: PersonRef | null;
}
interface Result {
  stories: Story[];
  total: number;
  entrants: number;
  totalPages: number;
}

export default function AdminStoriesPage() {
  const [data, setData] = useState<Result | null>(null);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (p: number) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/stories?page=${p}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body.error || `Failed to load stories (${res.status})`);
        return;
      }
      setError("");
      setData(body);
    } catch {
      setError("Network error, please reload");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load(page);
  }, [load, page]);

  async function copyLink() {
    const link = `${window.location.origin}${STORY_PATH}`;
    try {
      await navigator.clipboard.writeText(link);
      toast.success("Link copied");
    } catch {
      toast.error(`Could not copy. The link is ${link}`);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-3 font-display text-2xl">
            <Trophy className="h-7 w-7 text-primary" />
            Success Stories
          </h1>
          <p className="mt-1 text-muted-foreground">
            {data
              ? `${plural(data.total, "story", "stories")} from ${plural(data.entrants, "phone number")}. Each number counts once in the draw.`
              : "Stories sent from the public form."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={copyLink}>
            <Copy className="me-2 h-4 w-4" /> Copy form link
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href={EXPORT_URL}>
              <Download className="me-2 h-4 w-4" /> Download CSV
            </a>
          </Button>
        </div>
      </div>

      {error && <LoadError message={error} onRetry={() => load(page)} />}

      {loading ? (
        <div className="flex justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      ) : error || !data ? null : data.stories.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center">
            <h2 className="text-lg font-medium">No stories yet</h2>
            <p className="text-sm text-muted-foreground">Copy the form link and share it. Stories show here as people send them.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {data.stories.map((s) => (
            <Card key={s.id}>
              <CardContent className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="font-semibold">
                      <bdi>{s.name}</bdi>
                    </h2>
                    <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
                      <a href={`tel:+${s.phone}`} dir="ltr" className="text-primary hover:underline">
                        {localPhone(s.phone)}
                      </a>
                      {s.member ? (
                        <span>
                          Member: <PersonLink p={s.member} />
                        </span>
                      ) : (
                        <span>No member with this number</span>
                      )}
                    </p>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground">{fmtDateTime(s.createdAt)}</span>
                </div>
                <p dir="auto" className="whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 text-sm leading-relaxed">
                  {s.story}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="secondary">{STORY_STAGES[s.stage]?.en ?? s.stage}</Badge>
                  <Badge variant={s.publish === "NO" ? "destructive" : "outline"}>Publish: {STORY_PUBLISH[s.publish]?.en ?? s.publish}</Badge>
                  {!s.inDraw && <Badge variant="outline">Repeat number, not counted again</Badge>}
                </div>
              </CardContent>
            </Card>
          ))}
          <Pager page={page} pages={data.totalPages} onPage={setPage} />
        </div>
      )}
    </div>
  );
}
