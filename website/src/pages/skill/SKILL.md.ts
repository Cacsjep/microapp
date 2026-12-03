// The same instructions as a skill for Claude.
import type { APIRoute } from 'astro';
import { skill } from '../../lib/llm';

export const GET: APIRoute = () => new Response(skill(), { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
