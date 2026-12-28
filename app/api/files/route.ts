import { filesChangeResponse, filesListResponse } from "@/src/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request) => filesListResponse(request);
export const POST = (request: Request) => filesChangeResponse(request);
