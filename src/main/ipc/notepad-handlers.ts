import type { DatabaseService } from '../services/database-service'
import type { NotepadCreateInput, NotepadUpdateInput } from '../../shared/notepad'

type NotepadServices = { db: DatabaseService }

export const listNotepadNotes = ({ db }: NotepadServices) => db.listNotepadNotes()
export const createNotepadNote = ({ db }: NotepadServices, input?: NotepadCreateInput) => db.createNotepadNote(input)
export const updateNotepadNote = ({ db }: NotepadServices, id: string, input: NotepadUpdateInput) => db.updateNotepadNote(id, input)
export const deleteNotepadNote = ({ db }: NotepadServices, id: string) => db.deleteNotepadNote(id)
