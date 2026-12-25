import { useRouter, type Href } from 'expo-router';
import { IconButton } from './Button';

export function useLeave(fallback: Href) {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace(fallback));
}

export const BackButton = ({ fallback }: { fallback: Href }) => <IconButton icon="chevron.left" label="Back" onPress={useLeave(fallback)} />;
