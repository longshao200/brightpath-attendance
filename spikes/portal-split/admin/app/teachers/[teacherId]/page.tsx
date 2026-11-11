import { HydrationMarker } from "../../hydration-marker";

export default async function DetailPage({ params }: { params: Promise<{ teacherId: string }> }) {
  const { teacherId } = await params;
  return <main>
    <h1>Main Admin Portal — Teacher {teacherId}</h1>
    <p data-route="teachers-detail" data-id={teacherId}>Deep-link test page.</p>
    <HydrationMarker />
  </main>;
}
