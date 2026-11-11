import { HydrationMarker } from "../../hydration-marker";

export default async function DetailPage({ params }: { params: Promise<{ classId: string }> }) {
  const { classId } = await params;
  return <main>
    <h1>Teacher Portal — Class {classId}</h1>
    <p data-route="classes-detail" data-id={classId}>Deep-link test page.</p>
    <HydrationMarker />
  </main>;
}
