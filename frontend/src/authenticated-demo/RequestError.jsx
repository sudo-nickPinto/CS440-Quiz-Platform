import { useState } from 'react'
import { useAuth0 } from '@auth0/auth0-react'
import { Link } from 'react-router'
import { NEEDS_INTERACTION, PASSWORD_CONNECTION, returnToState } from '../api'

export default function RequestError({ error, retry }) {
  const { loginWithRedirect, logout } = useAuth0()
  const [signInFailed, setSignInFailed] = useState(false)

  if (!error) return null

  // The account was deactivated after the app loaded; retrying won't help.
  if (error.code === 'inactive_account') {
    return (
      <div className="qp-error" role="alert">
        <p>
          This account has been deactivated. Contact your professor if you think
          this is a mistake.
        </p>
        <button
          type="button"
          onClick={() =>
            logout({ logoutParams: { returnTo: window.location.origin } })
          }
        >
          Log out
        </button>
      </div>
    )
  }

  // Missing or off-limits (a quiz from another class, a deleted session):
  // retrying can't help, so say so and offer a way back instead. Only for
  // page loads (they pass retry); a refused action keeps its message.
  if (retry && (error.status === 404 || error.status === 403)) {
    return (
      <div className="cl-state qp-missing" role="alert">
        <h2>{error.status === 404 ? 'Not found' : 'Access unavailable'}</h2>
        {/* The server's reason ("Submission not found.") is the most
            specific; the generic line covers responses without one. */}
        <p>
          {error.message ||
            (error.status === 404
              ? 'This page may have been moved to the trash or never existed.'
              : 'You do not have permission to view this page.')}
        </p>
        <Link to="/app/classes">Back to classes</Link>
      </div>
    )
  }

  const signInNeeded =
    error.status === 401 ||
    NEEDS_INTERACTION.includes(error.error)

  return (
    <div className="qp-error" role="alert">
      <p>{error.message || 'The request failed.'}</p>

      {error instanceof TypeError && (
        <p>
          Check your connection. If you were saving or hosting,
          the server may have completed the request; check before
          submitting again.
        </p>
      )}

      {signInFailed && (
        <p>Sign-in could not start. Please reload and try again.</p>
      )}

      {signInNeeded ? (
        <button
          type="button"
          onClick={() => {
            setSignInFailed(false)
            void loginWithRedirect({
              appState: returnToState(),
              authorizationParams: { connection: PASSWORD_CONNECTION },
            }).catch(() => {
              setSignInFailed(true)
            })
          }}
        >
          Sign in again
        </button>
      ) : retry ? (
        <button type="button" onClick={retry}>
          Retry loading
        </button>
      ) : null}
    </div>
  )
}
