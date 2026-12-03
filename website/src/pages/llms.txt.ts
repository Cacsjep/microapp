// The instructions for an AI assistant that writes services, as plain text.
import type { APIRoute } from 'astro';
import { instructions } from '../lib/llm';

export const GET: APIRoute = () => new Response(instructions(), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
