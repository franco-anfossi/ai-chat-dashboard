import { useParams } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function ChatDetail() {
  const { id } = useParams<{ id: string }>();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Chat {id}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
