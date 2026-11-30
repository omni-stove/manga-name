import { m } from '@manga/i18n'
import { Typography, YStack } from '@manga/ui'
import { createFileRoute, getRouteApi, Link, useNavigate } from '@tanstack/react-router'
import { EpisodeReader } from '../episode-reader'
import { useProject } from '../use-project'

export const Route = createFileRoute('/p/$projectId/episodes/$episodeId_/read')({
  component: ReadEpisode,
})

const projectRoute = getRouteApi('/p/$projectId')

/** 話のページを見開きで通して読む画面。閉じると話の画面に戻る。編集はしないので viewer でも開ける */
function ReadEpisode() {
  const { projectId, episodeId } = Route.useParams()
  const { store } = projectRoute.useLoaderData()
  const { library } = Route.useRouteContext()
  const project = useProject(store)
  const navigate = useNavigate()
  const episode = project.episodes.find((e) => e.id === episodeId)
  // 開いている間に Undo や他の人の操作でエピソードが消えることがある
  if (!episode) {
    return (
      <YStack as="section" gap={16} align="start">
        <Typography variant="title">{m.web_episode_not_found()}</Typography>
        <Link to="/p/$projectId" params={{ projectId }}>
          {m.web_episode_back_to_list()}
        </Link>
      </YStack>
    )
  }
  return (
    <EpisodeReader
      key={episode.id}
      project={project}
      episode={episode}
      loadAsset={library.loadAsset}
      onClose={() =>
        void navigate({ to: '/p/$projectId/episodes/$episodeId', params: { projectId, episodeId } })
      }
    />
  )
}
