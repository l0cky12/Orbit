import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { isUnsupported } from '../../api/client';
import type { SkillSummary } from '../../api/schema';
import { findSkills, readInstructions } from '../../lib/skills';
import { SkillEditor } from '../../skills/SkillEditor';
import { useClient } from '../../state/app';
import { useResource } from '../../state/use-resource';
import { BackButton } from '../../ui/BackButton';
import { IconButton } from '../../ui/Button';
import { Field } from '../../ui/Field';
import { Card } from '../../ui/Glass';
import { Label } from '../../ui/Label';
import { Row } from '../../ui/Row';
import { Notice, Screen, Trouble } from '../../ui/Screen';

/** The instructions of each skill, from the moment that a search needs them. After the list reloads, the old ones stay until the new ones are here. */
function useInstructions(skills: readonly SkillSummary[] | undefined, isSearching: boolean) {
  const client = useClient();
  const [read, setRead] = useState<{ of: readonly SkillSummary[]; instructions: ReadonlyMap<string, string> } | null>(null);
  const known = useRef<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!skills || !isSearching) return;
    let isCurrent = true;
    void readInstructions(client.skill, skills, known.current).then((instructions) => {
      if (!isCurrent) return;
      known.current = instructions;
      setRead({ of: skills, instructions });
    });
    return () => {
      isCurrent = false;
    };
  }, [client, skills, isSearching]);
  return { instructions: read?.instructions, isReading: isSearching && read?.of !== skills };
}

export default function SkillsTab() {
  const router = useRouter();
  const client = useClient();
  const resource = useResource(client.skills);
  const { data, error, reload } = resource;
  const [query, setQuery] = useState('');
  const [isAdding, setAdding] = useState(false);
  const isSearching = query.trim() !== '';
  const { instructions, isReading } = useInstructions(data?.skills, isSearching);
  const open = (slug: string) => router.push({ pathname: '/skill/[slug]', params: { slug } });

  if (isUnsupported(error)) {
    return (
      <Screen title="Skills" lead={<BackButton fallback="/" />} resource={resource}>
        <Notice icon="arrow.down.circle" title="Update Skydocked on your computer" text="The version on your computer does not have skills yet. Chats still work." />
      </Screen>
    );
  }
  const shown = data && findSkills(data.skills, query, instructions);
  const isPartial = !isReading && data?.skills.some(({ slug }) => !instructions?.has(slug));
  return (
    <Screen title="Skills" lead={<BackButton fallback="/" />} resource={resource} action={data && <IconButton icon="plus" label="New skill" onPress={() => setAdding(true)} />}>
      {error ? <Trouble error={error} onRetry={() => void reload()} /> : null}
      {data && (data.skills.length > 0 || isSearching) && (
        <Field testID="skill-search" label="Search" value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false} clearButtonMode="while-editing" returnKeyType="search" />
      )}
      {data?.skills.length === 0 && <Notice icon="book" title="No skills yet" text="A skill is a Markdown playbook that Skydocked reads when a task needs it. Tap + to write one." />}
      {shown && shown.length > 0 && (
        <Card>
          {shown.map(({ slug, name, description }) => (
            <Row key={slug} icon="book" title={name} detail={description} onPress={() => open(slug)} />
          ))}
        </Card>
      )}
      {isReading && <Label color="textSoft">Looking through the instructions too</Label>}
      {isSearching && isPartial && <Label color="textSoft">Some skills could not be read, so the search covers only their name and description.</Label>}
      {isSearching && !isReading && shown?.length === 0 && <Label color="textSoft">No skill matches your search.</Label>}
      {data && data.broken.length > 0 && !isSearching && (
        <Card>
          <Label variant="strong">Skills with a problem</Label>
          {data.broken.map(({ folder, problem }) => (
            <Row key={folder} title={folder} detail={problem} />
          ))}
        </Card>
      )}
      {isAdding && (
        <SkillEditor
          skill={null}
          onClose={() => setAdding(false)}
          onSaved={({ slug }) => {
            setAdding(false);
            open(slug);
          }}
        />
      )}
    </Screen>
  );
}
