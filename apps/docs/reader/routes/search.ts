import { manualEntries } from '../content.server';
export async function loader() { return Response.json(await manualEntries()); }
