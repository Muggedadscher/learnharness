import { filesContentResponse, filesUploadResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// This exact route skips Proxy body cloning, NOT its request policy.
export const GET = (request: Request) => filesContentResponse(request);
export const POST = (request: Request) => filesUploadResponse(request);
