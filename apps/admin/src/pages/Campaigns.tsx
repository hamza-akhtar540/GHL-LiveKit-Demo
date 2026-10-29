import { useState } from "react";
import Button from "@mui/material/Button";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";
import Chip from "@mui/material/Chip";
import type { GridColDef } from "@mui/x-data-grid";
import { post, useApi } from "../api";
import { useAuth } from "../auth";
import { fmtDate } from "../format";
import { useFeedback } from "../components/feedback";
import { DataTable, ErrorNote, PageHeader, StatusChip } from "../components/ui";
import { Box, Stack, Typography } from "../components/sys";

interface Step {
  step: number;
  channel: string;
  subject: string | null;
  body: string;
  status: string;
  createdAt: string;
}
interface Enrolment {
  id: string;
  name: string | null;
  channel: string;
  status: string;
  step: number;
  simulated: boolean;
  lastReply: string | null;
  startedAt: string;
  repliedAt: string | null;
  steps: Step[];
}
interface Scenario {
  id: string;
  title: string;
  blurb: string;
  channel: string;
  outcome: "books" | "asks" | "lost";
}
interface Res {
  items: Enrolment[];
  scenarios: Scenario[];
}

const CHANNEL: Record<string, string> = { IG: "Instagram", FB: "Facebook" };
const channelName = (c: string) => CHANNEL[c] ?? c;

export function CampaignsPage() {
  const { data, error, reload } = useApi<Res>("campaigns", { refreshMs: 4_000 });
  const { isAdmin } = useAuth();
  const { run } = useFeedback();
  const [open, setOpen] = useState<string | null>(null);
  // The scenario launcher is for rehearsal; it stays out of sight on a recording.
  const showLab = window.location.hash.includes("lab=1");

  async function start(s: Scenario) {
    await run(`Started: ${s.title}`, () => post("demo/run", { id: s.id }));
    setTimeout(reload, 1500);
  }

  const columns: GridColDef<Enrolment>[] = [
    { field: "name", headerName: "Lead", flex: 1, minWidth: 150, valueGetter: (_v, r) => r.name ?? "—" },
    {
      field: "channel",
      headerName: "Channel",
      width: 120,
      renderCell: (p) => <Chip size="small" variant="outlined" label={channelName(p.row.channel)} />,
    },
    { field: "status", headerName: "Status", width: 150, renderCell: (p) => <StatusChip value={p.row.status} /> },
    {
      field: "step",
      headerName: "Progress",
      width: 150,
      renderCell: (p) => (
        <Stack direction="row" gap={0.5}>
          {[1, 2, 3].map((n) => (
            <Box
              key={n}
              sx={{ width: 22, height: 8, borderRadius: 4, bgcolor: n <= p.row.step ? "primary.main" : "action.disabledBackground" }}
            />
          ))}
        </Stack>
      ),
    },
    { field: "lastReply", headerName: "Their reply", flex: 1.4, minWidth: 200, valueGetter: (_v, r) => r.lastReply ?? "—" },
    { field: "startedAt", headerName: "Started", width: 170, valueGetter: (_v, r) => fmtDate(r.startedAt) },
  ];

  const selected = data?.items.find((e) => e.id === open);

  return (
    <>
      <PageHeader
        title="Campaigns"
        subtitle="Every new lead is answered on the channel they used. A reply stops the campaign, moves the deal and alerts a person."
      />
      <ErrorNote error={error} />

      {isAdmin && showLab && (
        <Card sx={{ mb: 3 }}>
          <CardContent>
            <Typography variant="overline" color="text.secondary">Run a test lead</Typography>
            <Typography variant="body2" color="text.secondary" mb={2}>
              Creates a made-up lead and plays the whole story. Messages appear in GoHighLevel's Conversations and the deal moves in Opportunities. Nothing is delivered to anyone.
            </Typography>
            <Stack gap={1}>
              {["Email", "IG", "FB", "WhatsApp", "SMS"].map((ch) => (
                <Stack key={ch} direction="row" gap={1} alignItems="center" flexWrap="wrap">
                  <Typography variant="subtitle2" sx={{ width: 90 }}>{channelName(ch)}</Typography>
                  {data?.scenarios
                    .filter((s) => s.channel === ch && s.id !== "silent")
                    .map((s) => (
                      <Button
                        key={s.id}
                        size="small"
                        variant="outlined"
                        color={s.outcome === "books" ? "success" : s.outcome === "lost" ? "error" : "primary"}
                        title={s.blurb}
                        onClick={() => void start(s)}
                      >
                        {s.outcome === "books" ? "Books" : s.outcome === "asks" ? "Asks questions" : "Takes info, lost"}
                      </Button>
                    ))}
                </Stack>
              ))}
              {data?.scenarios.filter((s) => s.id === "silent").map((s) => (
                <Stack key={s.id} direction="row" gap={1} alignItems="center">
                  <Typography variant="subtitle2" sx={{ width: 90 }}>Silent</Typography>
                  <Button size="small" variant="outlined" color="inherit" title={s.blurb} onClick={() => void start(s)}>
                    Never answers → 3 follow-ups → lost
                  </Button>
                </Stack>
              ))}
            </Stack>
          </CardContent>
        </Card>
      )}

      <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: { xs: "1fr", lg: selected ? "3fr 2fr" : "1fr" } }}>
        <DataTable
          rows={data?.items ?? []}
          columns={columns}
          emptyText="No campaigns yet. One starts automatically for each new lead."
          onRowClick={(p) => setOpen(p.row.id)}
          initialState={{ pagination: { paginationModel: { pageSize: 10 } } }}
          pageSizeOptions={[10, 25]}
        />
        {selected && (
          <Card>
            <CardContent>
              <Stack direction="row" justifyContent="space-between" alignItems="center" mb={1}>
                <Typography variant="h6">{selected.name ?? "Lead"}</Typography>
                <Button size="small" onClick={() => setOpen(null)}>Close</Button>
              </Stack>
              <Stack gap={1.5}>
                {selected.steps.map((s) => (
                  <Box key={s.step} sx={{ border: 1, borderColor: "divider", borderRadius: 1.5, p: 1.5 }}>
                    <Stack direction="row" justifyContent="space-between" mb={0.5}>
                      <Typography variant="caption" color="text.secondary">
                        Step {s.step} · {channelName(s.channel)} · {fmtDate(s.createdAt)}
                      </Typography>
                      <StatusChip value={s.status} />
                    </Stack>
                    {s.subject && <Typography variant="subtitle2">{s.subject}</Typography>}
                    <Typography variant="body2" sx={{ whiteSpace: "pre-wrap" }}>{s.body}</Typography>
                  </Box>
                ))}
                {selected.lastReply && (
                  <Box sx={{ borderLeft: 3, borderColor: "success.main", pl: 1.5 }}>
                    <Typography variant="caption" color="text.secondary">They replied · {fmtDate(selected.repliedAt)}</Typography>
                    <Typography variant="body2">{selected.lastReply}</Typography>
                  </Box>
                )}
                {!selected.steps.length && <Typography variant="body2" color="text.secondary">Nothing sent yet.</Typography>}
              </Stack>
            </CardContent>
          </Card>
        )}
      </Box>
    </>
  );
}
