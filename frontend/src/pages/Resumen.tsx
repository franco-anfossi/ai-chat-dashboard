import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export default function Resumen() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Resumen</CardTitle>
      </CardHeader>
      <CardContent className="text-sm text-muted-foreground">
        En construcción — sub-proyecto 5.
      </CardContent>
    </Card>
  );
}
