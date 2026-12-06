import { Card, CardContent, Stack, Typography } from '@mui/material';

export default function PlacesInformation() {
  return <Card className="panel-card" sx={{ maxWidth: 760 }}><CardContent>
    <Stack spacing={2}>
      <Typography variant="h5" fontWeight={700}>Google Places terms and privacy</Typography>
      <Typography variant="h6">Terms of use</Typography>
      <Typography>Google Places search in Email Marketing CMS includes Google Maps features and content. Use of those features and content is subject to the <a href="https://policies.google.com/terms">Google Terms of Service</a> and <a href="https://maps.google.com/help/terms_maps/">Google Maps Additional Terms of Service</a>.</Typography>
      <Typography variant="h6">Privacy</Typography>
      <Typography>When you search Google Places or request another page, Email Marketing CMS sends your search text and any page token to Google. Google handles this data under the <a href="https://policies.google.com/privacy">Google Privacy Policy</a>. The CMS displays the returned business information in the current view and does not store it in Search History or Email Results.</Typography>
    </Stack>
  </CardContent></Card>;
}
