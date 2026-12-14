import {
  Box,
  Button,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  LinearProgress,
  RadioGroup,
  Theme,
  Typography,
  alpha,
  useTheme
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { GxRadio } from '../../../shared/components/GxRadio';
import { useZarrDataStore } from '../../../stores/ZarrDataStore';
import { formatReportAsText } from './ZarrValidator.helpers';
import { useZarrValidation } from './ZarrValidator.hooks';
import { ZarrValidationMode, ZarrValidationSection, ZarrValidationSeverity } from './ZarrValidator.types';

const MODES: ZarrValidationMode[] = ['quick', 'full'];
const SEVERITIES: ZarrValidationSeverity[] = ['error', 'warning', 'info'];
const SECTIONS: ZarrValidationSection[] = ['root', 'images', 'cells', 'transcripts', 'misc'];

type ZarrValidatorDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  validation: ReturnType<typeof useZarrValidation>;
};

export const ZarrValidatorDialog = ({ isOpen, onClose, validation }: ZarrValidatorDialogProps) => {
  const theme = useTheme();
  const sx = styles(theme);
  const { t } = useTranslation();
  const fileName = useZarrDataStore((store) => store.fileName);
  const [isCopied, setIsCopied] = useState(false);
  const [mode, setMode] = useState<ZarrValidationMode>('quick');
  const { isRunning, progress, report, start, cancel } = validation;

  const severityColor: Record<ZarrValidationSeverity, string> = {
    error: theme.palette.error.main,
    warning: theme.palette.warning.main,
    info: theme.palette.info.main
  };
  const countBySeverity = (severity: ZarrValidationSeverity) =>
    report?.issues.filter((issue) => issue.severity === severity).length ?? 0;

  const handleCopy = async () => {
    if (!report) return;
    await navigator.clipboard.writeText(formatReportAsText(report, fileName));
    setIsCopied(true);
    window.setTimeout(() => setIsCopied(false), 2000);
  };

  return (
    <Dialog
      open={isOpen}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      sx={sx.dialog}
    >
      <DialogTitle sx={sx.dialogTitle}>
        <Typography sx={sx.dialogTitleText}>{t('devTools.zarrValidation.title')}</Typography>
        <IconButton
          onClick={onClose}
          sx={sx.closeButton}
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={sx.dialogContent}>
        <RadioGroup
          value={mode}
          onChange={(event) => setMode(event.target.value as ZarrValidationMode)}
          sx={sx.modes}
        >
          {MODES.map((modeOption) => (
            <FormControlLabel
              key={modeOption}
              value={modeOption}
              disabled={isRunning}
              control={<GxRadio />}
              label={
                <Box>
                  <Typography sx={sx.modeTitle}>{t(`devTools.zarrValidation.modes.${modeOption}`)}</Typography>
                  <Typography sx={sx.secondaryText}>
                    {t(`devTools.zarrValidation.modes.${modeOption}Description`)}
                  </Typography>
                </Box>
              }
            />
          ))}
        </RadioGroup>

        <Box sx={sx.actions}>
          {isRunning ? (
            <Button
              variant="outlined"
              onClick={cancel}
            >
              {t('devTools.zarrValidation.cancel')}
            </Button>
          ) : (
            <Button
              variant="contained"
              onClick={() => start(mode)}
              sx={sx.startButton}
            >
              {t('devTools.zarrValidation.start')}
            </Button>
          )}
          {report && !isRunning && (
            <Button
              variant="outlined"
              onClick={handleCopy}
            >
              {isCopied ? t('devTools.zarrValidation.copied') : t('devTools.zarrValidation.copyReport')}
            </Button>
          )}
        </Box>

        {isRunning && (
          <Box sx={sx.progress}>
            <LinearProgress
              variant={progress?.total ? 'determinate' : 'indeterminate'}
              value={progress?.total ? (progress.done / progress.total) * 100 : 0}
            />
            {progress && (
              <Typography sx={sx.secondaryText}>
                {t('devTools.zarrValidation.progress', {
                  section: t(`devTools.zarrValidation.sections.${progress.section}`),
                  done: progress.done,
                  total: progress.total
                })}
              </Typography>
            )}
          </Box>
        )}

        {report && !isRunning && (
          <Box sx={sx.report}>
            <Typography sx={sx.summary}>
              {SEVERITIES.map((severity) => (
                <Box
                  component="span"
                  key={severity}
                  sx={{ color: severityColor[severity] }}
                >
                  {`${t(`devTools.zarrValidation.severities.${severity}`, { count: countBySeverity(severity) })}  `}
                </Box>
              ))}
            </Typography>
            <Typography sx={sx.secondaryText}>
              {t('devTools.zarrValidation.stats', {
                arrays: report.checkedArrays,
                tiles: report.checkedTiles,
                seconds: (report.durationMs / 1000).toFixed(1)
              })}
              {report.isCancelled && ` · ${t('devTools.zarrValidation.cancelled')}`}
            </Typography>
            {!report.issues.length && <Typography>{t('devTools.zarrValidation.noIssues')}</Typography>}
            {SECTIONS.map((section) => {
              const issues = report.issues.filter((issue) => issue.section === section);
              if (!issues.length) return null;
              return (
                <Box key={section}>
                  <Typography sx={sx.sectionTitle}>{t(`devTools.zarrValidation.sections.${section}`)}</Typography>
                  {issues.map((issue) => (
                    <Box
                      key={`${issue.severity}-${issue.message}`}
                      sx={{ ...sx.issue, borderLeftColor: severityColor[issue.severity] }}
                    >
                      <Typography>
                        {issue.message}
                        {issue.count > 1 && (
                          <Box
                            component="span"
                            sx={sx.count}
                          >{` ×${issue.count}`}</Box>
                        )}
                      </Typography>
                      {issue.examples.map((example) => (
                        <Typography
                          key={example}
                          sx={sx.example}
                        >
                          {example}
                        </Typography>
                      ))}
                    </Box>
                  ))}
                </Box>
              );
            })}
          </Box>
        )}
      </DialogContent>
    </Dialog>
  );
};

const styles = (theme: Theme) => ({
  dialog: {
    '& .MuiDialog-paper': {
      backgroundColor: theme.palette.background.paper,
      color: theme.palette.text.primary,
      maxWidth: '640px',
      maxHeight: '90vh',
      borderRadius: '10px'
    }
  },
  dialogTitle: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: theme.palette.gx.accent.greenBlue,
    padding: '12px 24px'
  },
  dialogTitleText: {
    fontWeight: 700,
    fontSize: '1.25rem',
    color: theme.palette.gx.primary.white
  },
  closeButton: {
    color: theme.palette.gx.primary.white,
    '&:hover': {
      backgroundColor: alpha(theme.palette.gx.primary.white, 0.1)
    }
  },
  dialogContent: {
    display: 'flex',
    flexDirection: 'column',
    gap: '16px',
    paddingTop: '16px !important'
  },
  secondaryText: {
    color: theme.palette.text.secondary
  },
  modes: {
    gap: '8px'
  },
  modeTitle: {
    fontWeight: 700
  },
  actions: {
    display: 'flex',
    gap: '8px'
  },
  startButton: {
    background: theme.palette.gx.gradients.brand(),
    fontWeight: 600
  },
  progress: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px'
  },
  report: {
    display: 'flex',
    flexDirection: 'column',
    gap: '12px'
  },
  summary: {
    fontWeight: 700
  },
  sectionTitle: {
    fontWeight: 700,
    textTransform: 'uppercase',
    marginBottom: '4px'
  },
  issue: {
    borderLeft: '4px solid',
    paddingLeft: '12px',
    marginBottom: '8px'
  },
  count: {
    color: theme.palette.text.secondary
  },
  example: {
    fontFamily: 'monospace',
    fontSize: '14px',
    color: theme.palette.text.secondary,
    overflowWrap: 'anywhere'
  }
});
