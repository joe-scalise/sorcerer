/** Git refs cannot contain spaces. Keep project folders and displayed session names intact. */
export function worktreeBranchName(projectPath: string, sessionName: string): string {
  // A remote browser may be running on a different OS from the repository.
  const folder = projectPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''
  return `${folder}/${sessionName}`.replace(/ +/g, '-')
}
