import { embedQuery } from "@/lib/ai/embeddings";
import { deleteBlobJson, putBlobJson } from "@/lib/blob/putBlobJson";
import { upsertInvestorVector } from "@/lib/upstash/vectorIndex";

export type BrainDumpSubmitter = {
  id?: string;
  email?: string;
  displayName?: string;
  source?: string;
};

export type IngestBrainDumpInput = {
  content: string;
  brainDumpType: string;
  title?: string;
  submitter?: BrainDumpSubmitter;
  sourceChannel: string;
  sourceSpaceName?: string;
  sourceThreadName?: string;
  sourceMessageName?: string;
  sourceSessionKey?: string;
  usedAttachments?: string[];
  submittedAt?: string;
};

export type IngestBrainDumpResult = {
  blobKey: string;
  blobUrl: string;
  createdAt: string;
  createdAtTs: number;
};

function normalizeWhitespace(value: unknown): string {
  return String(value ?? "")
    .replace(/\r/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeIsoDateTime(value?: string): string {
  const candidate = normalizeWhitespace(value);
  if (!candidate) return new Date().toISOString();
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString();
  return parsed.toISOString();
}

function toIsoDate(isoDateTime: string): string {
  return isoDateTime.slice(0, 10);
}

function toIsoDateEpochMs(isoDate: string): number {
  const timestamp = new Date(`${isoDate}T00:00:00.000Z`).getTime();
  if (Number.isNaN(timestamp)) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  return timestamp;
}

function toIsoDateTimeEpochMs(isoDateTime: string): number {
  const timestamp = new Date(isoDateTime).getTime();
  if (Number.isNaN(timestamp)) {
    throw new Error(`Invalid ISO datetime: ${isoDateTime}`);
  }
  return timestamp;
}

function normalizeSlug(value: unknown): string {
  const normalized = normalizeWhitespace(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return normalized || "unknown";
}

function chooseSubmitterKey(submitter?: BrainDumpSubmitter): string {
  return (
    normalizeSlug(submitter?.email) ||
    normalizeSlug(submitter?.id) ||
    normalizeSlug(submitter?.displayName) ||
    "unknown"
  );
}

function chooseSubmitterLabel(submitter?: BrainDumpSubmitter): string {
  return (
    normalizeWhitespace(submitter?.displayName) ||
    normalizeWhitespace(submitter?.email) ||
    normalizeWhitespace(submitter?.id) ||
    "unknown"
  );
}

export async function ingestBrainDumpIntoRag(
  input: IngestBrainDumpInput
): Promise<IngestBrainDumpResult> {
  const content = normalizeWhitespace(input.content);
  if (!content) {
    throw new Error("Cannot ingest an empty brain dump.");
  }

  const brainDumpType = normalizeSlug(input.brainDumpType);
  const sourceChannel = normalizeSlug(input.sourceChannel);
  const submittedAt = normalizeIsoDateTime(input.submittedAt);
  const date = toIsoDate(submittedAt);
  const dateTs = toIsoDateEpochMs(date);
  const contentCreatedAtTs = toIsoDateTimeEpochMs(submittedAt);
  const createdAt = new Date().toISOString();
  const createdAtTs = toIsoDateTimeEpochMs(createdAt);
  const title = normalizeWhitespace(input.title) || `${brainDumpType} brain dump`;
  const submitterKey = chooseSubmitterKey(input.submitter);
  const submitterLabel = chooseSubmitterLabel(input.submitter);
  const usedAttachments = Array.from(
    new Set((input.usedAttachments || []).map((row) => normalizeWhitespace(row)).filter(Boolean))
  );
  const segmentType = "brain_dump_full";
  const contentType = "brain_dump";
  const kind = segmentType;

  const basePath = `brain-dumps/${brainDumpType}/${sourceChannel}/${date}/${submitterKey}`;
  const textToEmbed = `${title}\n\n${content}`;
  const embedding = await embedQuery(textToEmbed);

  const blobPayload = {
    version: 1,
    content,
    title,
    contentType,
    segmentType,
    kind,
    brainDumpType,
    sourceChannel,
    sourceSpaceName: normalizeWhitespace(input.sourceSpaceName) || undefined,
    sourceThreadName: normalizeWhitespace(input.sourceThreadName) || undefined,
    sourceMessageName: normalizeWhitespace(input.sourceMessageName) || undefined,
    sourceSessionKey: normalizeWhitespace(input.sourceSessionKey) || undefined,
    submitter: {
      id: normalizeWhitespace(input.submitter?.id) || undefined,
      email: normalizeWhitespace(input.submitter?.email) || undefined,
      displayName: normalizeWhitespace(input.submitter?.displayName) || undefined,
      source: normalizeWhitespace(input.submitter?.source) || undefined,
      label: submitterLabel,
      key: submitterKey,
    },
    usedAttachments: usedAttachments.length ? usedAttachments : undefined,
    date,
    dateTs,
    contentCreatedAt: submittedAt,
    contentCreatedAtTs,
    createdAt,
    createdAtTs,
  };

  const blob = await putBlobJson(basePath, blobPayload);
  try {
    await upsertInvestorVector({
      id: blob.pathname,
      embedding,
      metadata: {
        blobKey: blob.pathname,
        contentType,
        segmentType,
        kind,
        title,
        date,
        dateTs,
        contentCreatedAt: submittedAt,
        contentCreatedAtTs,
        createdAt,
        createdAtTs,
        dataset: "brain_dumps",
        brainDumpType,
        sourceChannel,
        submitterLabel,
        submitterKey,
        submitterEmail: normalizeWhitespace(input.submitter?.email) || undefined,
        submitterId: normalizeWhitespace(input.submitter?.id) || undefined,
        submitterDisplayName: normalizeWhitespace(input.submitter?.displayName) || undefined,
        sourceSpaceName: normalizeWhitespace(input.sourceSpaceName) || undefined,
        sourceThreadName: normalizeWhitespace(input.sourceThreadName) || undefined,
        sourceMessageName: normalizeWhitespace(input.sourceMessageName) || undefined,
        sourceSessionKey: normalizeWhitespace(input.sourceSessionKey) || undefined,
        usedAttachments: usedAttachments.length ? usedAttachments : undefined,
      },
    });
  } catch (error) {
    await deleteBlobJson(blob.url).catch(() => undefined);
    throw error;
  }

  return {
    blobKey: blob.pathname,
    blobUrl: blob.url,
    createdAt,
    createdAtTs,
  };
}
